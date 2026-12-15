// Maintainer-only: generate an upstream comparison; never overwrite the hardened deployment.
// bun scripts/vendor-platform.mjs [supabase checkout]
import { readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
const source = resolve(process.argv[2] || "../supabase-runtime");
const revision = "bc27d2661edd09a5d0b8d76ce33da6d4071a756e";
if (
  execFileSync("git", ["-C", source, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== revision
)
  throw new Error("Revisión de Supabase no válida.");
const dir = ".cache/platform-vendor-review";
mkdirSync(dir + "/vendor", { recursive: true });
for (const part of ["db", "api/envoy"]) {
  const target = dir + "/vendor/" + part;
  mkdirSync(target, { recursive: true });
  // Copy only tracked upstream configuration, never generated data or secrets.
  const files = execFileSync("git", ["-C", source, "ls-files", "docker/volumes/" + part], {
    encoding: "utf8",
  })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  for (const file of files) {
    const suffix = file.slice(("docker/volumes/" + part + "/").length);
    if (suffix.includes("/") && part === "db") continue;
    cpSync(join(source, file), join(target, suffix));
  }
}
cpSync(join(source, "LICENSE"), dir + "/vendor/LICENSE.supabase");
const listener = dir + "/vendor/api/envoy/lds.template.yaml";
writeFileSync(
  listener,
  readFileSync(listener, "utf8").replace(
    /inline_string: "[^\n]+"/,
    'inline_string: "%DOWNSTREAM_REMOTE_ADDRESS_WITHOUT_PORT% %REQ(:METHOD)% %RESPONSE_CODE% %BYTES_SENT%\\n"',
  ),
);
cpSync(join(source, "docker/.env.example"), dir + "/vendor/supabase.env.example");
writeFileSync(
  dir + "/vendor/README.md",
  "# Supabase vendorizado\n\nRevisión " +
    revision +
    " (self-hosted/v0.8.3). Referencia upstream para comparar; no desplegar.\nLos controles de deploy/platform se mantienen manualmente y no se sobrescriben.\n",
);
console.log(
  "Referencia upstream creada en .cache/platform-vendor-review. Compare e incorpore manualmente; no es un despliegue.",
);
