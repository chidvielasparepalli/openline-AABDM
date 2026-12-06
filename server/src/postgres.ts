import { randomUUID } from "node:crypto";
import { createSyncFn } from "synckit";
import type { Database } from "./db.js";
import type { run } from "./postgres-worker.js";

export function openPostgres(url: string): Database {
  const execute = createSyncFn<typeof run>(new URL("./postgres-worker.js", import.meta.url));
  const id = randomUUID();
  execute(id, { kind: "connect", url });
  return {
    prepare(sql) {
      let position = 0;
      const text = sql.replace(/\?/g, () => `$${++position}`);
      const query = (...values: (string | number | null)[]) => execute(id, { kind: "query", text, values });
      return {
        all: (...values) => query(...values).rows,
        get: (...values) => query(...values).rows[0],
        run: (...values) => ({ changes: query(...values).changes }),
      };
    },
    exec(text) { execute(id, { kind: "query", text, values: [] }); },
    close() { execute(id, { kind: "close" }); },
  };
}
