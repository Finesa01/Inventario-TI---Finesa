import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import assert from "node:assert/strict";
const config = parseEnv(readFileSync("/config/supabase.env", "utf8"));
const isComposeFixture =
  config.COMPOSE_PROJECT_NAME.startsWith("finesa-platform-") &&
  config.APP_ORIGIN.startsWith("https://inventario.test:");
const isSecurityFixture =
  config.COMPOSE_PROJECT_NAME.startsWith("finesa-security-") &&
  config.APP_ORIGIN === "https://inventario.audit.invalid";
if (!isComposeFixture && !isSecurityFixture)
  throw new Error("Solo se permite la instalación sintética de pruebas.");
const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);
const pdf = Buffer.from("%PDF-1.4\n% Fixture de almacenamiento QA\n%%EOF\n");
for (const [path, body, type] of [
  ["qa/tecnico.png", image, "image/png"],
  ["qa/documento.pdf", pdf, "application/pdf"],
]) {
  const verify = process.argv.includes("--verify");
  const response = await fetch("http://api-gw:8000/storage/v1/object/actas/" + path, {
    method: verify ? "GET" : "POST",
    headers: {
      apikey: config.SERVICE_ROLE_KEY,
      Authorization: "Bearer " + config.SERVICE_ROLE_KEY,
      "Content-Type": type,
    },
    ...(verify ? {} : { body }),
  });
  assert.ok(response.ok, "Storage " + path + ": " + response.status);
  if (verify) assert.deepEqual(Buffer.from(await response.arrayBuffer()), body, path);
  else await response.body?.cancel();
}
console.log("PASS: archivos de Storage verificados byte por byte.");
