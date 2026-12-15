import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const require = createRequire("/app/package.json");
const lock = JSON.parse(readFileSync("/app/package-lock.json", "utf8"));
const versions = {
  "node_modules/@grpc/grpc-js": "1.14.5",
  "node_modules/@platformatic/telemetry/node_modules/@opentelemetry/propagator-jaeger": "2.9.0",
  "node_modules/brace-expansion": "2.1.7",
  "node_modules/@fastify/otel/node_modules/brace-expansion": "5.0.12",
  "node_modules/glob/node_modules/brace-expansion": "5.0.12",
  "node_modules/cross-spawn": "7.1.1",
  "node_modules/fast-copy": "4.1.0",
  "node_modules/@platformatic/telemetry/node_modules/fast-uri": "4.2.3",
  "node_modules/fast-json-stringify/node_modules/fast-uri": "4.2.3",
  "node_modules/fast-xml-parser": "5.12.1",
  "node_modules/glob": "13.0.7",
  "node_modules/ip-address": "10.7.4",
  "node_modules/systeminformation": "5.33.16",
  "node_modules/ws": "8.23.0",
};
for (const [path, expected] of Object.entries(versions)) {
  assert.equal(lock.packages[path].version, expected);
  assert.equal(JSON.parse(readFileSync(`/app/${path}/package.json`, "utf8")).version, expected);
}

assert.deepEqual(require("brace-expansion")("file{1,2}"), ["file1", "file2"]);
for (const parent of ["@fastify/otel", "glob"]) {
  const localRequire = createRequire(`/app/node_modules/${parent}/package.json`);
  assert.deepEqual(localRequire("brace-expansion").expand("file{1,2}"), ["file1", "file2"]);
}
const spawn = require("cross-spawn").sync(process.execPath, ["-e", "process.stdout.write('ok')"], {
  encoding: "utf8",
});
assert.equal(spawn.status, 0);
assert.equal(spawn.stdout, "ok");
assert.equal(require("ip-address").Address4.isValid("172.18.150.1"), true);
assert.equal(require("ip-address").Address6.isValid("2001:db8::1"), true);
const copied = { nested: { value: "test" } };
const cloned = require("fast-copy").copy(copied);
assert.deepEqual(cloned, copied);
assert.notEqual(cloned.nested, copied.nested);
for (const parent of ["@platformatic/telemetry", "fast-json-stringify"]) {
  const localRequire = createRequire(`/app/node_modules/${parent}/package.json`);
  const uri = localRequire("fast-uri");
  assert.equal(uri.parse("https://storage.example.test/files?a=1").host, "storage.example.test");
  assert.equal(
    uri.resolve("https://storage.example.test/a/", "../b"),
    "https://storage.example.test/b",
  );
}
const { XMLParser, XMLValidator } = require("fast-xml-parser");
const xml =
  "<ListBucketResult><Name>fixture</Name><Contents><Key>file</Key><Size>3</Size></Contents></ListBucketResult>";
assert.equal(XMLValidator.validate(xml), true);
assert.equal(new XMLParser().parse(xml).ListBucketResult.Contents.Size, 3);
const XMLBuilder = require("fast-xml-builder").default;
assert.equal(new XMLBuilder().build({ Key: "a&b" }), "<Key>a&amp;b</Key>");
assert.deepEqual(require("glob").globSync("/app/package.json"), ["/app/package.json"]);
assert.equal(require("systeminformation").version(), "5.33.16");
assert.equal(typeof require("@grpc/grpc-js").Server, "function");
assert.equal(typeof require("ws").WebSocketServer, "function");
const xattr = require("fs-xattr");
const testDir = mkdtempSync("/tmp/finesa-xattr-");
try {
  const path = `${testDir}/file`;
  writeFileSync(path, "synthetic storage fixture");
  xattr.setAttributeSync(path, "user.finesa-test", Buffer.from("ok"));
  assert.equal(xattr.getAttributeSync(path, "user.finesa-test").toString(), "ok");
} finally {
  rmSync(testDir, { recursive: true, force: true });
}
assert.equal(typeof require("@datadog/pprof").time.profile, "function");
assert.equal(Number.isSafeInteger(require("@datadog/pprof").getNativeThreadId()), true);
assert.equal(require("protobufjs").Writer.create().uint32(7).finish()[0], 7);

// The one exact upstream dependency replaced across a minor version is Jaeger
// 2.8 -> 2.9. Verify the propagator contract used by sdk-node 0.219 in telemetry.
const telemetry = createRequire(
  "/app/node_modules/@platformatic/telemetry/node_modules/@opentelemetry/sdk-node/package.json",
);
const { JaegerPropagator } = telemetry("@opentelemetry/propagator-jaeger");
const {
  ROOT_CONTEXT,
  trace,
  defaultTextMapSetter,
  defaultTextMapGetter,
} = require("@opentelemetry/api");
const original = {
  traceId: "12345678901234567890123456789012",
  spanId: "1234567890123456",
  traceFlags: 1,
};
const carrier = {};
const propagator = new JaegerPropagator();
propagator.inject(trace.setSpanContext(ROOT_CONTEXT, original), carrier, defaultTextMapSetter);
const restored = trace.getSpanContext(
  propagator.extract(ROOT_CONTEXT, carrier, defaultTextMapGetter),
);
assert.equal(restored.traceId, original.traceId);
assert.equal(restored.spanId, original.spanId);
assert.equal(restored.traceFlags, original.traceFlags);
console.log("PASS: dependencias corregidas de Storage, módulos nativos y contrato Jaeger.");
