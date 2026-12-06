import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

const pgPort = await freePort();
const port = await freePort();
const password = randomBytes(24).toString("hex");
const apiKey = randomBytes(24).toString("hex");
const cluster = new EmbeddedPostgres({
  databaseDir: await mkdtemp(join(tmpdir(), "openline-pg-test-")),
  port: pgPort, user: "postgres", password, persistent: false,
  authMethod: "scram-sha-256", postgresFlags: ["-h", "127.0.0.1"], autoRehydrateSymlinks: true,
});
let gateway;
async function start() {
  gateway = fork(new URL("../dist/index.js", import.meta.url), [], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), HTTP_GATEWAY_API_KEY: apiKey,
      DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${pgPort}/postgres` },
    execArgv: [], silent: true,
  });
  gateway.stderr.on("data", data => process.stderr.write(data));
  for (let i = 0; i < 150; i++) {
    if (gateway.exitCode !== null) throw new Error("gateway exited during startup");
    if (await fetch(`http://127.0.0.1:${port}/health`).then(r => r.ok).catch(() => false)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("gateway startup timed out");
}
async function stop() {
  if (!gateway || gateway.exitCode !== null || gateway.signalCode) return;
  const exited = once(gateway, "exit");
  gateway.kill();
  await exited;
}
function request(path, body, headers = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, { method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
}
try {
  await cluster.initialise();
  await cluster.start();
  const client = cluster.getPgClient("postgres", "127.0.0.1");
  await client.connect();
  await client.query(await readFile(new URL("../sql/openline.sql", import.meta.url), "utf8"));
  await client.end();
  await start();
  const login = { email: "owner@example.test", password };
  const setup = await request("/v1/auth/setup", login);
  assert.equal(setup.status, 200);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const pairing = await request("/v1/pairing", {}, { cookie });
  assert.equal(pairing.status, 201);
  const paired = await request("/v1/pair", { code: (await pairing.json()).code, name: "Test handset" });
  assert.equal(paired.status, 201);
  const { device, deviceToken } = await paired.json();
  const event = { type: "event", callId: "restart-test", eventId: "ring", event: "call.ringing",
    timestamp: new Date().toISOString(), payload: { direction: "incoming", number: "5550100" } };
  const eventPath = `/v1/devices/${device.id}/events`;
  assert.equal((await request(eventPath, event, { "x-device-token": deviceToken })).status, 202);
  await stop();
  await start();
  assert.equal((await request("/v1/auth/login", { ...login, password: "incorrect" })).status, 401);
  assert.equal((await request("/v1/auth/login", login)).status, 200);
  const stored = await request("/v1/calls/restart-test", undefined, { cookie });
  assert.equal(stored.status, 200);
  assert.equal((await stored.json()).call.state, "ringing");
  assert.equal((await request(eventPath, event, { "x-device-token": "incorrect" })).status, 401);
  assert.equal((await request(eventPath, { ...event, eventId: "end", event: "call.disconnected" },
    { "x-device-token": deviceToken })).status, 202);
  assert.equal((await (await request("/v1/calls/restart-test", undefined, { cookie })).json()).call.state, "ended");
  console.log("PostgreSQL restart passed: password login, session, paired device token, call history and terminal state.");
} finally {
  await stop();
  await cluster.stop();
}
