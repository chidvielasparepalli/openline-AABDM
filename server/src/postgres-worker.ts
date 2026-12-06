import pg from "pg";
import { runAsWorker } from "synckit";

type Request = { kind: "connect"; url: string } | { kind: "close" } |
  { kind: "query"; text: string; values: (string | number | null)[] };
type Session = { pool: pg.Pool; transaction?: pg.PoolClient };
const sessions = new Map<string, Session>();

export async function run(id: string, request: Request): Promise<{ rows: Record<string, unknown>[]; changes: number }> {
  if (request.kind === "connect") {
    const url = new URL(request.url);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    for (const key of ["sslmode", "sslcert", "sslkey", "sslrootcert", "ssl", "options"]) url.searchParams.delete(key);
    const pool = new pg.Pool({
      connectionString: url.toString(), ssl: local ? false : { rejectUnauthorized: true },
      max: 1, connectionTimeoutMillis: 10000, statement_timeout: 10000,
      onConnect: async client => { await client.query("SET search_path TO openline, pg_catalog"); },
    });
    pool.on("error", () => console.error("Idle PostgreSQL connection lost"));
    try {
      await pool.query("SELECT token_hash FROM openline.devices LIMIT 0");
    } catch (error) {
      await pool.end();
      throw error;
    }
    sessions.set(id, { pool });
  } else {
    const session = sessions.get(id);
    if (!session) throw new Error("PostgreSQL session unavailable");
    if (request.kind === "query") {
      if (request.text === "BEGIN") session.transaction = await session.pool.connect();
      try {
        const result = await (session.transaction ?? session.pool).query(request.text, request.values);
        if (request.text === "COMMIT" || request.text === "ROLLBACK") {
          session.transaction?.release();
          session.transaction = undefined;
        }
        return { rows: result.rows, changes: result.rowCount ?? 0 };
      } catch (error) {
        if (["BEGIN", "COMMIT", "ROLLBACK"].includes(request.text)) {
          session.transaction?.release(true);
          session.transaction = undefined;
        }
        throw error;
      }
    }
    sessions.delete(id);
    session.transaction?.release(true);
    await session.pool.end();
  }
  return { rows: [], changes: 0 };
}
runAsWorker(run);
