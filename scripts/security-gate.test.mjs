import test from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  actionableFindings,
  expectedImages,
  reportName,
  sanitizedReport,
} from "../deploy/platform/security-gate.mjs";

const gatePath = fileURLToPath(new URL("../deploy/platform/security-gate.mjs", import.meta.url));
const imageId = `sha256:${"a".repeat(64)}`;
function report(image) {
  return {
    SchemaVersion: 2,
    ArtifactType: "container_image",
    ArtifactName: image,
    Metadata: { ImageID: imageId },
    Results: [
      { Target: "test", Packages: [{ Name: "example", Version: "1" }], Vulnerabilities: [] },
    ],
  };
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "finesa-security-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const image of expectedImages()) {
    const name = join(dir, reportName(image));
    writeFileSync(`${name}.json`, JSON.stringify(report(image)));
    writeFileSync(`${name}.image-id.txt`, imageId + "\n");
    writeFileSync(
      `${name}.cdx.json`,
      JSON.stringify({ bomFormat: "CycloneDX", specVersion: "1.6" }),
    );
  }
  return dir;
}
function runGate(dir) {
  return spawnSync(process.execPath, [gatePath, dir], {
    encoding: "utf8",
    env: { ...process.env, RELEASE_TAG: "fc79fc6-docker" },
  });
}

test("el gate bloquea avisos altos/críticos corregibles sin ocultar paquetes o sistemas", () => {
  const report = {
    Results: [
      {
        Target: "test",
        Vulnerabilities: [
          { VulnerabilityID: "high-fixed", PkgName: "pkg", Severity: "HIGH", FixedVersion: "2.0" },
          { VulnerabilityID: "critical-fixed", Severity: "CRITICAL", FixedVersion: "3.0" },
          { VulnerabilityID: "high-unfixed", Severity: "HIGH" },
          { VulnerabilityID: "medium-fixed", Severity: "MEDIUM", FixedVersion: "2.0" },
        ],
      },
    ],
  };
  assert.deepEqual(
    actionableFindings(report).map((item) => item.id),
    ["high-fixed", "critical-fixed"],
  );
  assert.equal(report.Results[0].Vulnerabilities.length, 4);
  assert.deepEqual(actionableFindings({}), []);
});

test("los artefactos excluyen ENV, historial, etiquetas y resultados de secretos, conservando paquetes y avisos", () => {
  const source = report(expectedImages()[0]);
  source.Metadata.ImageConfig = {
    config: { Env: ["KEY=synthetic-private-marker"], Labels: { key: "synthetic-private-marker" } },
    history: [{ created_by: "RUN synthetic-private-marker" }],
  };
  source.Metadata.Reference = { Password: "synthetic-private-marker" };
  source.Results[0].Secrets = [{ Match: "synthetic-private-marker" }];
  source.Results[0].Packages = [{ Name: "example", Version: "1" }];
  source.Results[0].Vulnerabilities = [{ VulnerabilityID: "test", Severity: "HIGH" }];
  const safe = sanitizedReport(source);
  assert.equal(JSON.stringify(safe).includes("synthetic-private-marker"), false);
  assert.deepEqual(safe.Results[0].Packages, source.Results[0].Packages);
  assert.deepEqual(safe.Results[0].Vulnerabilities, source.Results[0].Vulnerabilities);
  assert.ok(source.Metadata.ImageConfig);
});

test("el gate CLI exige diez imágenes, IDs y SBOM válidos", (t) => {
  const dir = fixture(t);
  assert.equal(runGate(dir).status, 0);
  const source = report("postgrest/postgrest:v14.18");
  delete source.Results;
  writeFileSync(join(dir, `${reportName(source.ArtifactName)}.json`), JSON.stringify(source));
  const limited = runGate(dir);
  assert.equal(limited.status, 0);
  assert.match(limited.stderr, /Cobertura limitada/);
});

test("el gate CLI falla por hallazgos corregibles y conserva la evidencia", (t) => {
  const dir = fixture(t);
  const path = join(dir, `${reportName(expectedImages()[0])}.json`);
  const source = JSON.parse(readFileSync(path));
  source.Results[0].Vulnerabilities.push({
    VulnerabilityID: "synthetic-high",
    Severity: "HIGH",
    FixedVersion: "2",
  });
  writeFileSync(path, JSON.stringify(source));
  assert.equal(runGate(dir).status, 1);
  assert.match(readFileSync(path, "utf8"), /synthetic-high/);
});

test("el gate falla ante evidencia incompleta, ajena, corrupta o de otra imagen", async (t) => {
  const changes = {
    "informe ausente": (path) => rmSync(`${path}.json`),
    "SBOM ausente": (path) => rmSync(`${path}.cdx.json`),
    "SBOM inválido": (path) => writeFileSync(`${path}.cdx.json`, "{}"),
    "imagen distinta": (path) => writeFileSync(`${path}.image-id.txt`, `sha256:${"b".repeat(64)}`),
    "referencia ajena": (path) =>
      writeFileSync(`${path}.json`, JSON.stringify(report("otra:latest"))),
    "diez informes ajenos": (path) => {
      copyFileSync(`${path}.json`, join(dirname(path), "ajeno.json"));
      rmSync(`${path}.json`);
    },
    "JSON inválido con datos sensibles": (path) =>
      writeFileSync(`${path}.json`, '{"synthetic-private-marker"'),
    "resultados inválidos": (path) =>
      writeFileSync(
        `${path}.json`,
        JSON.stringify({ ...report(expectedImages()[0]), Results: {} }),
      ),
    "avisos inválidos": (path) => {
      const source = report(expectedImages()[0]);
      source.Results[0].Vulnerabilities = {};
      writeFileSync(`${path}.json`, JSON.stringify(source));
    },
    "sin cobertura inesperada": (path) => {
      const source = report(expectedImages()[0]);
      source.Results = [];
      writeFileSync(`${path}.json`, JSON.stringify(source));
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    await t.test(name, (st) => {
      const dir = fixture(st);
      change(join(dir, reportName(expectedImages()[0])));
      const result = runGate(dir);
      assert.equal(result.status, 1);
      assert.equal(`${result.stdout}${result.stderr}`.includes("synthetic-private-marker"), false);
    });
  }
});

test(
  "el shell bloquea errores del escáner y no conserva informes privados ni resultados antiguos",
  { skip: process.platform === "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "finesa-scan-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const scripts = join(root, "deploy", "platform");
    const bin = join(root, "bin");
    mkdirSync(scripts, { recursive: true });
    mkdirSync(bin);
    copyFileSync(gatePath, join(scripts, "security-gate.mjs"));
    copyFileSync(join(dirname(gatePath), "scan-images.sh"), join(scripts, "scan-images.sh"));
    writeFileSync(join(bin, "docker"), `#!/bin/sh\nprintf '%s\\n' '${imageId}'\n`, { mode: 0o700 });
    writeFileSync(
      join(bin, "trivy"),
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const output = args[args.indexOf('--output') + 1];
const ref = args.at(-1);
if (args[0] === 'image') {
  if (process.env.FAKE_SCAN_ERROR && ref.includes('tools:')) {
    fs.writeFileSync(output, 'synthetic-private-marker');
    process.exit(2);
  }
  const report = ${JSON.stringify(report("PLACEHOLDER"))};
  report.ArtifactName = ref;
  report.Metadata.ImageConfig = { config: { Env: ['synthetic-private-marker'] } };
  fs.writeFileSync(output, JSON.stringify(report));
} else {
  const source = fs.readFileSync(ref, 'utf8');
  if (source.includes('synthetic-private-marker')) process.exit(3);
  fs.writeFileSync(output, JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6' }));
}
`,
      { mode: 0o700 },
    );
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TRIVY_BIN: join(bin, "trivy"),
      RELEASE_TAG: "fc79fc6-docker",
    };
    const run = (extra = {}) =>
      spawnSync("bash", [join(scripts, "scan-images.sh")], {
        cwd: root,
        env: { ...env, ...extra },
        encoding: "utf8",
      });
    const successful = run();
    assert.equal(successful.status, 0, successful.stderr);
    const output = join(root, ".cache", "security-ci", "images");
    assert.equal(readdirSync(output).length, 30);
    const failed = run({ FAKE_SCAN_ERROR: "1" });
    assert.equal(failed.status, 2);
    assert.equal(readdirSync(output).filter((name) => name.endsWith(".json")).length, 2);
    assert.equal(runGate(output).status, 1);
    for (const name of readdirSync(output))
      assert.equal(
        readFileSync(join(output, name), "utf8").includes("synthetic-private-marker"),
        false,
      );
  },
);
