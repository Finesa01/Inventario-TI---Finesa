// Run inside an authorized or deliberately unauthorized test network.
import https from "node:https";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import assert from "node:assert/strict";
const config = parseEnv(readFileSync("/config/supabase.env", "utf8"));
const origin = new URL(config.APP_ORIGIN);
const ca = readFileSync("/config/tls/fullchain.pem");
function request(path, extra = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: process.env.SMOKE_PROXY_HOST || "proxy",
        port: 443,
        servername: origin.hostname,
        path,
        ca,
        headers: { host: origin.host, ...extra },
      },
      (response) => {
        let body = "";
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode, headers: response.headers, body }),
        );
      },
    );
    req.setTimeout(15000, () => req.destroy(new Error("Timeout")));
    req.on("error", reject);
    req.end();
  });
}
if (process.argv.includes("--expect-denied")) {
  for (const path of [
    "/",
    "/health/ready",
    "/auth/v1/health",
    "/rest/v1/",
    "/storage/v1/status",
    "/firmar/no-token",
    "/assets/app.js",
    "/realtime/v1/websocket",
  ]) {
    const response = await request(path, {
      "x-forwarded-for": "172.29.248.10",
      "cf-connecting-ip": "172.29.248.10",
    });
    assert.equal(response.status, 403, path);
  }
  console.log("PASS: redes no autorizadas y cabeceras falsificadas rechazadas.");
} else {
  for (const path of [
    "/",
    "/health/live",
    "/health/ready",
    "/auth/v1/health",
    "/storage/v1/status",
  ]) {
    const response = await request(path, { apikey: config.ANON_KEY });
    assert.equal(response.status, 200, path);
    assert.ok(response.headers["strict-transport-security"], path);
  }
  for (const path of [
    "/pg/",
    "/mcp",
    "/auth/v1/admin/users",
    "/auth/v1/%61dmin/users",
    "/realtime/v1/api/tenants",
    "/functions/v1/test",
  ]) {
    assert.equal((await request(path)).status, 404, path);
  }
  assert.equal((await request("/rest/v1/actas?select=id&limit=0")).status, 401);
  console.log("PASS: aplicación, HTTPS, APIs cliente y bloqueo de administración.");
}
