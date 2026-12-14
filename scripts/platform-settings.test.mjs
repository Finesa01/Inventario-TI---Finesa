import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBuild } from "../deploy/platform/settings.mjs";
const env = {
  APP_ORIGIN: "https://inventario.test",
  PUBLIC_SIGNATURE_ORIGIN: "https://inventario.test",
  SUPABASE_PUBLISHABLE_KEY: "public-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "private-test-key",
  TRUSTED_PROXY_IPS: "172.29.248.2",
  INTERNAL_NETWORK_CIDRS: "172.18.150.0/23",
};
const build = { url: env.APP_ORIGIN, key: env.SUPABASE_PUBLISHABLE_KEY };
test("configuration matches the immutable public build", () => {
  assert.doesNotThrow(() => validateBuild(build, env));
  assert.throws(() => validateBuild(build, { ...env, APP_ORIGIN: "https://other.test" }));
  assert.throws(() => validateBuild(build, { ...env, SUPABASE_PUBLISHABLE_KEY: "changed" }));
  assert.throws(() => validateBuild(build, { ...env, TRUSTED_PROXY_IPS: "" }));
  assert.throws(() => validateBuild(build, { ...env, APP_ORIGIN: "http://inventario.test" }));
});
