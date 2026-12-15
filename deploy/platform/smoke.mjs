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
    "/api/session",
    "/api/backend/rest/v1/actas?select=id&limit=0",
    "/api/backend/storage/v1/object/facturas/test",
    "/api/events",
  ]) {
    const response = await request(path, {
      "x-forwarded-for": "172.29.248.10",
      "cf-connecting-ip": "172.29.248.10",
    });
    assert.equal(response.status, 403, path);
  }
  console.log("PASS: redes no autorizadas y cabeceras falsificadas rechazadas.");
} else {
  const healthPaths = process.argv.includes("--app-only")
    ? ["/", "/health/live"]
    : ["/", "/health/live", "/health/ready"];
  for (const path of healthPaths) {
    const response = await request(path, { apikey: config.ANON_KEY });
    assert.equal(response.status, 200, path);
    assert.ok(response.headers["strict-transport-security"], path);
    assert.equal(response.headers["x-content-type-options"], "nosniff", path);
    assert.equal(response.headers["referrer-policy"], "no-referrer", path);
    assert.equal(response.headers["x-frame-options"], "DENY", path);
    assert.match(response.headers["content-security-policy"], /frame-ancestors 'none'/, path);
  }
  for (const path of [
    "/pg/",
    "/mcp",
    "/auth/v1/admin/users",
    "/auth/v1/%61dmin/users",
    "/realtime/v1/api/tenants",
    "/functions/v1/test",
    "/auth/v1/health",
    "/storage/v1/status",
    "/rest/v1/actas?select=id&limit=0",
    "/realtime/v1/websocket",
  ]) {
    assert.equal((await request(path)).status, 404, path);
  }
  assert.equal((await request("/api/backend/rest/v1/actas?select=id&limit=0")).status, 401);
  assert.equal((await request("/", { origin: "https://otra-aplicacion.invalid" })).status, 403);
  const sameOrigin = await request("/", { origin: origin.origin });
  assert.equal(sameOrigin.headers["access-control-allow-origin"], origin.origin);
  assert.equal(sameOrigin.headers["access-control-allow-credentials"], "true");
  const nonce = sameOrigin.headers["content-security-policy"].match(/'nonce-([^']+)'/)?.[1];
  assert.ok(nonce, "SSR debe publicar una CSP con nonce");
  const scripts = [...sameOrigin.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length, "HTML SSR contiene scripts de hidratación");
  for (const [, attributes, content] of scripts) {
    const src = attributes.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    if (content.trim() && !/\btype=["']application\/(?:ld\+)?json["']/i.test(attributes)) {
      assert.equal(
        attributes.match(/\bnonce=["']([^"']+)["']/i)?.[1],
        nonce,
        "nonce de script inline",
      );
    }
    if (src) {
      const url = new URL(src, origin);
      assert.equal(url.origin, origin.origin, "script del mismo origen");
      assert.equal((await request(url.pathname + url.search)).status, 200, src);
    }
  }
  const session = await request("/api/session");
  assert.equal(session.status, 200, "sesión anónima");
  assert.equal(JSON.parse(session.body).user, null, "no se publica una sesión sin credenciales");
  assert.equal(
    (await request("/api/session", { origin: "https://otra-aplicacion.invalid" })).status,
    403,
  );
  console.log("PASS: aplicación, HTTPS, cabeceras, CORS explícito y bloqueo de Supabase directo.");
}
