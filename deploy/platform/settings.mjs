import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export const appKeys = [
  "AD_ENABLED",
  "AD_API_URL",
  "AD_CIPHER",
  "AD_AES_KEY",
  "AD_AES_IV",
  "AD_ALLOW_HTTP_FINESA",
  "AD_LDAP_URL",
  "AD_LDAP_BASE_DN",
  "AD_LDAP_BIND_DN",
  "AD_LDAP_PASSWORD",
  "ACTAS_SMTP_HOST",
  "ACTAS_SMTP_PASSWORD",
  "SUPABASE_SERVICE_ROLE_KEY",
];
export function loadAppSecrets(file, env = process.env) {
  const values = parseEnv(readFileSync(file, "utf8"));
  for (const key of Object.keys(values)) {
    if (!appKeys.includes(key)) throw new Error("Variable no permitida en app.env: " + key);
    env[key] = values[key];
  }
}
export function validateBuild(build, env = process.env) {
  const url = new URL(env.APP_ORIGIN || "");
  if (
    url.protocol !== "https:" ||
    url.origin !== env.APP_ORIGIN ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("APP_ORIGIN debe ser un origen HTTPS.");
  if (build.url !== env.APP_ORIGIN || build.key !== env.SUPABASE_PUBLISHABLE_KEY)
    throw new Error("La configuración pública cambió. Reconstruya la imagen antes de iniciar.");
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.TRUSTED_PROXY_IPS || !env.INTERNAL_NETWORK_CIDRS)
    throw new Error("Falta configuración privada o de red.");
  if (env.PUBLIC_SIGNATURE_ORIGIN !== env.APP_ORIGIN)
    throw new Error("El origen de firmas no coincide con APP_ORIGIN.");
}
