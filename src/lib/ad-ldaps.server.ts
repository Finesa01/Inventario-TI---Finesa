import { readFileSync } from "node:fs";
import { Client, EqualityFilter, AndFilter } from "ldapts";

export function ldapsConfig(env: NodeJS.ProcessEnv = process.env) {
  const url = new URL(env.AD_LDAP_URL || "");
  if (
    url.protocol !== "ldaps:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname && url.pathname !== "/")
  )
    throw new Error("Configure una URL LDAPS válida.");
  const baseDN = env.AD_LDAP_BASE_DN;
  const bindDN = env.AD_LDAP_BIND_DN;
  const password = env.AD_LDAP_PASSWORD_FILE
    ? readFileSync(env.AD_LDAP_PASSWORD_FILE, "utf8").replace(/\r?\n$/, "")
    : env.AD_LDAP_PASSWORD;
  const ca = env.AD_LDAP_CA_FILE ? readFileSync(env.AD_LDAP_CA_FILE) : undefined;
  if (!baseDN || !bindDN || !password || !ca)
    throw new Error("Falta configurar la consulta LDAPS.");
  return { url: url.toString(), baseDN, bindDN, password, ca };
}

export function ldapsIdentity(usuario: string, rows: Record<string, unknown>[]) {
  if (rows.length !== 1) throw new Error("Usuario AD no encontrado o ambiguo.");
  const row = rows[0]!;
  const name = row.sAMAccountName;
  const flags = Number(row.userAccountControl);
  if (
    typeof name !== "string" ||
    name.toLowerCase() !== usuario ||
    !Number.isInteger(flags) ||
    flags < 0 ||
    (flags & 2) !== 0 ||
    typeof row.displayName !== "string" ||
    typeof row.mail !== "string" ||
    row.mail.toLowerCase().endsWith("@empleados.finesa.local")
  )
    throw new Error("Usuario AD inactivo o incompleto.");
  return { usuarioAD: usuario, nombre: row.displayName, email: row.mail, activo: true as const };
}

export async function obtenerIdentidadLdaps(usuario: string) {
  const config = ldapsConfig();
  const client = new Client({
    url: config.url,
    connectTimeout: 4000,
    timeout: 8000,
    tlsOptions: { ca: config.ca, minVersion: "TLSv1.2", rejectUnauthorized: true },
  });
  try {
    await client.bind(config.bindDN, config.password);
    const { searchEntries, searchReferences } = await client.search(config.baseDN, {
      scope: "sub",
      sizeLimit: 2,
      timeLimit: 8,
      filter: new AndFilter({
        filters: [
          new EqualityFilter({ attribute: "objectCategory", value: "person" }),
          new EqualityFilter({ attribute: "objectClass", value: "user" }),
          new EqualityFilter({ attribute: "sAMAccountName", value: usuario }),
        ],
      }),
      attributes: ["sAMAccountName", "displayName", "mail", "userAccountControl"],
    });
    if (searchReferences.length) throw new Error("La búsqueda AD requiere otra base de consulta.");
    return ldapsIdentity(usuario, searchEntries);
  } finally {
    await client.unbind().catch(() => undefined);
  }
}
