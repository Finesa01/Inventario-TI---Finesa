// Run in the Linux tools container as root with a read-only source checkout mounted.
// Example: node /work/deploy/platform/test-network-policy.mjs
// Uses only synthetic configuration under /tmp; never connects to application services.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

assert.equal(process.platform, "linux", "Execute this test in the Linux tools container.");
assert.equal(process.getuid(), 0, "The tools test requires root for synthetic file ownership.");

const platform = dirname(fileURLToPath(import.meta.url));
const root = resolve(platform, "../..");
const expected = [
  "172.18.150.0/23",
  "172.18.126.0/23",
  "10.10.70.0/24",
  "10.10.40.0/24",
  "10.10.60.0/24",
  "10.10.50.0/24",
];
const preservedKeys = [
  "POSTGRES_PASSWORD",
  "JWT_SECRET",
  "ANON_KEY",
  "SERVICE_ROLE_KEY",
  "SECRET_KEY_BASE",
  "REALTIME_DB_ENC_KEY",
  "VAULT_ENC_KEY",
];
const scratch = mkdtempSync("/tmp/finesa-network-policy-");
const envAt = (directory, file = "supabase.env") =>
  parseEnv(readFileSync(join(directory, file), "utf8"));
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function initialize(directory, extra = []) {
  const result = spawnSync(
    process.execPath,
    [join(platform, "manage.mjs"), "init", "--origin", "https://inventario.test", ...extra],
    {
      env: { ...process.env, CONFIG_DIR: directory },
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    },
  );
  // Do not expose config values if a child fails.
  assert.equal(result.status, 0, "Synthetic configuration initialization failed.");
}

function verifyPolicy(directory, networks = expected) {
  assert.deepEqual(envAt(directory).INTERNAL_NETWORK_CIDRS.split(","), networks);
  const geo = readFileSync(join(directory, "allowed.geo"), "utf8").trim().split("\n");
  assert.deepEqual(
    geo,
    networks.map((network) => `${network} 1;`),
  );
}

function verifyOriginalKeys(directory, source) {
  const imported = envAt(directory);
  for (const key of preservedKeys) {
    assert.ok(source[key] && imported[key] === source[key], `${key} must remain unchanged.`);
  }
  assert.ok(
    envAt(directory, "app.env").SUPABASE_SERVICE_ROLE_KEY === source.SERVICE_ROLE_KEY,
    "The application must retain the imported service role key.",
  );
}

try {
  assert.deepEqual(JSON.parse(readFileSync(join(platform, "corporate-networks.json"))), expected);
  for (const path of [join(root, ".env.example"), join(platform, "configuration.example")]) {
    assert.equal(parseEnv(readFileSync(path, "utf8")).INTERNAL_NETWORK_CIDRS, expected.join(","));
  }
  console.log("PASS: both examples and the default policy contain exactly the six approved CIDRs.");

  const fresh = join(scratch, "fresh");
  initialize(fresh);
  verifyPolicy(fresh);
  console.log("PASS: fresh initialization renders exactly the approved networks.");

  const legacy = join(scratch, "legacy-synthetic-backup");
  cpSync(fresh, legacy, { recursive: true });
  const legacyEnv = join(legacy, "supabase.env");
  writeFileSync(
    legacyEnv,
    readFileSync(legacyEnv, "utf8").replace(
      /^INTERNAL_NETWORK_CIDRS=.*$/m,
      "INTERNAL_NETWORK_CIDRS='10.0.0.0/8,172.16.0.0/12'",
    ),
  );
  writeFileSync(
    join(legacy, "lan.json"),
    JSON.stringify({ allowedNetworks: ["192.168.0.0/16", "172.18.0.0/16"] }),
    { mode: 0o600 },
  );
  const originalKeys = envAt(legacy);
  const originalHash = hash(legacyEnv);
  const imported = join(scratch, "imported");
  initialize(imported, ["--import", legacy]);
  verifyPolicy(imported);
  verifyOriginalKeys(imported, originalKeys);
  assert.equal(hash(legacyEnv), originalHash, "Import must not modify its source backup.");
  console.log("PASS: import discards obsolete env/lan networks and preserves all original keys.");

  const override = ["172.29.248.10/32"];
  for (const importedSource of [false, true]) {
    const directory = join(scratch, importedSource ? "qa-import" : "qa-fresh");
    initialize(directory, [
      ...(importedSource ? ["--import", legacy] : []),
      "--networks",
      override.join(","),
    ]);
    verifyPolicy(directory, override);
    if (importedSource) verifyOriginalKeys(directory, originalKeys);
  }
  console.log("PASS: an explicit isolated QA network override remains available for init/import.");
} finally {
  // This is the unique directory returned by mkdtempSync, not a caller-supplied target.
  assert.ok(scratch.startsWith("/tmp/finesa-network-policy-") && dirname(scratch) === "/tmp");
  rmSync(scratch, { recursive: true, force: true });
}
