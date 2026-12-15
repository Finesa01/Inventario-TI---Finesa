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
  "ACTAS_SMTP_NAME",
  "ACTAS_SMTP_USER",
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
export function validateProductionTransports(env) {
  let ad;
  let ldap;
  try {
    ad = new URL(env.AD_API_URL);
    ldap = new URL(env.AD_LDAP_URL);
  } catch {
    throw new Error("Configure las URL del microservicio AD y de LDAPS antes de producción.");
  }
  const httpInternoPermitido =
    env.AD_ALLOW_HTTP_FINESA === "true" &&
    ["http://10.238.56.132:8129/userinfo", "http://10.240.42.243:8127/userinfo"].includes(ad.href);
  if (
    !(ad.protocol === "https:" || httpInternoPermitido) ||
    ad.username ||
    ad.password ||
    ad.search ||
    ad.hash ||
    !ad.pathname.endsWith("/userinfo")
  )
    throw new Error(
      "AD HTTP solo se permite hacia el microservicio interno aprobado, con AD_ALLOW_HTTP_FINESA=true; no agregue credenciales ni parámetros a la URL.",
    );
  if (ldap.protocol !== "ldaps:" || ldap.username || ldap.password)
    throw new Error(
      "La consulta del directorio requiere LDAPS y credenciales en archivos privados.",
    );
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
