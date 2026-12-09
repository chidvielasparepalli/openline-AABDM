import pg from "pg";
import { rootCertificates } from "node:tls";

// Public Supabase root CA; only used for Supabase database endpoints.
const supabaseRoot = "-----BEGIN CERTIFICATE-----\nMIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL\nBQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l\ndyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh\nc2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow\nazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD\nYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug\nUm9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW\nQyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q\nDmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2\nGtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi\ncvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4\nO4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt\nNaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX\nuXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt\naUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU\ntVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b\nVW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6\njB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx\nCea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2\nCMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P\no/bKiIz+Fq8=\n-----END CERTIFICATE-----";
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
      connectionString: url.toString(), ssl: local ? false : { rejectUnauthorized: true, ...(url.hostname.endsWith(".supabase.com") || url.hostname.endsWith(".supabase.co") ? { ca: [...rootCertificates, supabaseRoot] } : {}) },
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
