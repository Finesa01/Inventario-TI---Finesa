import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBuild, validateProductionTransports } from "../deploy/platform/settings.mjs";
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
test("production permits only approved internal AD HTTP endpoints and LDAPS", () => {
  const safe = {
    AD_API_URL: "http://10.238.56.132:8129/userinfo",
    AD_LDAP_URL: "ldaps://directory.finesa.test:636",
    AD_ALLOW_HTTP_FINESA: "true",
  };
  assert.doesNotThrow(() => validateProductionTransports(safe));
  assert.doesNotThrow(() =>
    validateProductionTransports({ ...safe, AD_API_URL: "http://10.240.42.243:8127/userinfo" }),
  );
  assert.throws(() => validateProductionTransports({ ...safe, AD_ALLOW_HTTP_FINESA: "false" }));
  for (const url of [
    "http://10.238.56.132:8129/otro",
    "http://10.238.56.132:8128/userinfo",
    "http://127.0.0.1:8129/userinfo",
    "http://10.238.56.132.evil.test:8129/userinfo",
    "https://user:password@ad.finesa.test/login",
  ])
    assert.throws(() => validateProductionTransports({ ...safe, AD_API_URL: url }));
  assert.throws(() =>
    validateProductionTransports({ ...safe, AD_LDAP_URL: "ldap://directory.finesa.test:389" }),
  );
  assert.throws(() =>
    validateProductionTransports({
      ...safe,
      AD_LDAP_URL: "ldaps://user:password@directory.finesa.test",
    }),
  );
});
