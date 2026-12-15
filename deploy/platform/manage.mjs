import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  cpSync,
  statSync,
  createReadStream,
  chmodSync,
  lstatSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createHash, randomBytes, createHmac } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { parseEnv } from "node:util";
import { BlockList, isIP } from "node:net";
import { migrationChecksums } from "../../scripts/migration-checksum.mjs";
import { appKeys, validateProductionTransports } from "./settings.mjs";
import { telemetryDefaults, validateTelemetryConfig } from "./telemetry-config.mjs";

const here = new URL(".", import.meta.url);
const PG_IMAGE = "supabase/postgres:17.6.1.136";
const configDir = process.env.CONFIG_DIR || "/config";
const getArg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const readEnv = (path) => parseEnv(readFileSync(path, "utf8"));
const privateWrite = (path, content) => {
  writeFileSync(path, content, { mode: 0o600, flag: "wx" });
};
function serialize(values) {
  return (
    Object.entries(values)
      .map(([key, value]) => {
        const v = String(value ?? "");
        if (/[\r\n']/.test(v)) throw new Error("Valor no representable en archivo privado: " + key);
        return key + "='" + v + "'";
      })
      .join("\n") + "\n"
  );
}
function token(role, secret) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body =
    encode({ alg: "HS256", typ: "JWT" }) +
    "." +
    encode({ role, iss: "supabase", iat: now, exp: now + 315360000 });
  return body + "." + createHmac("sha256", secret).update(body).digest("base64url");
}
function validateNetwork(cidr) {
  const [ip, bits, extra] = cidr.split("/");
  const family = isIP(ip || "");
  if (
    !family ||
    extra !== undefined ||
    !/^\d+$/.test(bits || "") ||
    Number(bits) < 1 ||
    Number(bits) > (family === 4 ? 32 : 128)
  )
    throw new Error("Red CIDR inválida: " + cidr);
  const block = new BlockList();
  block.addSubnet(ip, Number(bits), family === 4 ? "ipv4" : "ipv6");
  return block;
}
function render() {
  const env = readEnv(join(configDir, "supabase.env"));
  const url = new URL(env.APP_ORIGIN || "");
  if (
    url.protocol !== "https:" ||
    url.origin !== env.APP_ORIGIN ||
    !/^[a-zA-Z0-9.-]+$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Configure APP_ORIGIN como origen HTTPS con nombre DNS.");
  const networks = (env.INTERNAL_NETWORK_CIDRS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!networks.length) throw new Error("Configure las redes autorizadas.");
  networks.forEach(validateNetwork);
  const edge = validateNetwork(env.EDGE_SUBNET);
  const backend = validateNetwork(env.BACKEND_SUBNET);
  if (
    isIP(env.EDGE_SUBNET.split("/")[0]) !== 4 ||
    isIP(env.BACKEND_SUBNET.split("/")[0]) !== 4 ||
    edge.check(env.BACKEND_SUBNET.split("/")[0], "ipv4") ||
    backend.check(env.EDGE_SUBNET.split("/")[0], "ipv4")
  )
    throw new Error("Las redes Docker deben ser IPv4 y no pueden solaparse.");
  const addresses = [env.PROXY_IP, env.API_GATEWAY_IP, env.APP_IP];
  if (
    new Set(addresses).size !== 3 ||
    addresses.some((ip) => isIP(ip || "") !== 4 || !edge.check(ip, "ipv4"))
  )
    throw new Error(
      "PROXY_IP, API_GATEWAY_IP y APP_IP deben ser distintas y pertenecer a EDGE_SUBNET.",
    );
  writeFileSync(join(configDir, "allowed.geo"), networks.map((c) => c + " 1;").join("\n") + "\n", {
    mode: 0o644,
  });
  writeFileSync(
    join(configDir, "nginx.conf"),
    readFileSync(new URL("nginx.template.conf", here), "utf8")
      .replaceAll("__HOST__", url.hostname)
      .replaceAll("__ORIGIN__", url.origin),
    { mode: 0o644 },
  );
}
function init() {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (existsSync(join(configDir, "supabase.env")) || existsSync(join(configDir, "app.env")))
    throw new Error("La configuración ya existe. No se reemplazan sus claves.");
  const imported = getArg("--import");
  let old = {};
  let app = {};
  // A backup preserves data and keys, but must not restore an obsolete access policy.
  const networks = JSON.parse(readFileSync(new URL("corporate-networks.json", here), "utf8")).join(
    ",",
  );
  if (imported) {
    const envFile = existsSync(join(imported, "supabase.env"))
      ? join(imported, "supabase.env")
      : join(imported, "supabase", ".env");
    old = readEnv(envFile);
    for (const file of ["ad.env", "smtp.env", "app.env"]) {
      if (existsSync(join(imported, file))) Object.assign(app, readEnv(join(imported, file)));
    }
    for (const key of [
      "POSTGRES_PASSWORD",
      "JWT_SECRET",
      "ANON_KEY",
      "SERVICE_ROLE_KEY",
      "SECRET_KEY_BASE",
      "REALTIME_DB_ENC_KEY",
    ])
      if (!old[key]) throw new Error("Respaldo sin clave original: " + key);
  }
  const secret = randomBytes(32).toString("hex");
  const generated = Object.fromEntries(
    [
      "POSTGRES_PASSWORD",
      "DASHBOARD_PASSWORD",
      "SECRET_KEY_BASE",
      "VAULT_ENC_KEY",
      "PG_META_CRYPTO_KEY",
      "S3_PROTOCOL_ACCESS_KEY_SECRET",
      "S3_PROTOCOL_ACCESS_KEY_ID",
    ].map((key) => [key, randomBytes(key === "SECRET_KEY_BASE" ? 48 : 24).toString("hex")]),
  );
  const origin = getArg("--origin");
  if (!origin) throw new Error("Indique --origin https://nombre-dns.");
  const env = {
    ...readEnv(new URL("vendor/supabase.env.example", here)),
    ...generated,
    JWT_SECRET: secret,
    ANON_KEY: token("anon", secret),
    SERVICE_ROLE_KEY: token("service_role", secret),
    REALTIME_DB_ENC_KEY: randomBytes(8).toString("hex"),
    DASHBOARD_USERNAME: "finesa",
    ...telemetryDefaults,
    ...old,
    COMPOSE_PROJECT_NAME: getArg("--project", "finesa-inventario"),
    APP_ORIGIN: origin,
    SUPABASE_PUBLIC_URL: origin,
    API_EXTERNAL_URL: origin + "/auth/v1",
    SITE_URL: origin,
    ADDITIONAL_REDIRECT_URLS: origin + "/restablecer",
    POSTGRES_HOST: "db",
    POSTGRES_PORT: "5432",
    POSTGRES_DB: "postgres",
    // Imported physical backups must first boot the exact source image; upgrading
    // its OS layer is a separate, validated step after inventory comparison.
    POSTGRES_IMAGE: imported ? old.POSTGRES_IMAGE || PG_IMAGE : "",
    DISABLE_SIGNUP: "true",
    ENABLE_ANONYMOUS_USERS: "false",
    ENABLE_PHONE_SIGNUP: "false",
    SMTP_HOST: "",
    SMTP_USER: "",
    SMTP_PASS: "",
    OPENAI_API_KEY: "",
    INTERNAL_NETWORK_CIDRS: getArg("--networks", networks),
    EDGE_SUBNET: getArg("--subnet", "172.29.248.0/29"),
    BACKEND_SUBNET: getArg("--backend-subnet", "172.29.247.0/24"),
    PROXY_IP: getArg("--proxy-ip", "172.29.248.2"),
    API_GATEWAY_IP: getArg("--gateway-ip", "172.29.248.3"),
    APP_IP: getArg("--app-ip", "172.29.248.4"),
    HTTPS_PORT: getArg("--port", "443"),
    BIND_IP: getArg("--bind", "0.0.0.0"),
    RELEASE_TAG: "fc79fc6-docker",
  };
  // These entries affect Compose invocation and must never be inherited.
  for (const key of ["COMPOSE_FILE", "DOCKER_SOCKET_LOCATION", "FINESA_CONFIG_DIR"])
    delete env[key];
  if (!/^[a-z0-9][a-z0-9_-]+$/.test(env.COMPOSE_PROJECT_NAME))
    throw new Error("Nombre de proyecto no válido.");
  const filteredApp = Object.fromEntries(
    Object.entries(app).filter(([key]) => appKeys.includes(key)),
  );
  filteredApp.SUPABASE_SERVICE_ROLE_KEY = env.SERVICE_ROLE_KEY;
  filteredApp.AD_ENABLED ||= "false";
  privateWrite(join(configDir, "supabase.env"), serialize(env));
  privateWrite(join(configDir, "app.env"), serialize(filteredApp));
  mkdirSync(join(configDir, "tls"), { mode: 0o700 });
  const telemetryDir = join(configDir, "telemetry");
  mkdirSync(telemetryDir, { mode: 0o700 });
  // Keep the optional collector credential in a private, separately mounted
  // directory. Import only regular JSON files, never links or unrelated config.
  if (imported && existsSync(join(imported, "telemetry"))) {
    const source = join(imported, "telemetry");
    if (!lstatSync(source).isDirectory() || lstatSync(source).isSymbolicLink())
      throw new Error("El directorio de telemetría importado no es válido.");
    for (const name of readdirSync(source)) {
      const stat = lstatSync(join(source, name));
      if (
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.json$/.test(name) ||
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.size > 16384
      )
        throw new Error("La configuración de telemetría contiene un archivo no admitido.");
      privateWrite(join(telemetryDir, name), readFileSync(join(source, name)));
      execFileSync("chown", ["1000:1000", join(telemetryDir, name)]);
    }
  }
  execFileSync("chown", ["1000:1000", telemetryDir]);
  writeFileSync(join(configDir, "ad-ca.pem"), "", { mode: 0o644 });
  if (imported && existsSync(join(imported, "ad-ca.pem")))
    cpSync(join(imported, "ad-ca.pem"), join(configDir, "ad-ca.pem"));
  // The app runs as uid 1000. Its secret is readable by this uid, while the host directory stays private.
  execFileSync("chown", ["1000:1000", join(configDir, "app.env")]);
  render();
  console.log("Configuración creada. Complete AD/LDAPS, SMTP y certificados; ejecute preflight.");
}
function databaseEnv() {
  const env = readEnv(process.env.DB_SECRETS_FILE || "/run/secrets/supabase.env");
  return {
    ...process.env,
    PGHOST: "db",
    PGPORT: "5432",
    PGDATABASE: "postgres",
    PGUSER: "postgres",
    PGPASSWORD: env.POSTGRES_PASSWORD,
  };
}
function psql(sql, capture = false) {
  const result = spawnSync(
    "psql",
    ["-X", "-v", "ON_ERROR_STOP=1", ...(capture ? ["-At"] : ["-q"])],
    {
      env: databaseEnv(),
      input: sql,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: capture ? "pipe" : ["pipe", "inherit", "inherit"],
    },
  );
  if (result.status !== 0) throw new Error("Falló la operación PostgreSQL; revise el diagnóstico.");
  return result.stdout;
}
function migrate() {
  const files = readdirSync("/app/supabase/migrations")
    .filter((n) => /^\d+_[a-z0-9_]+\.sql$/.test(n))
    .sort();
  let sql =
    "SELECT pg_advisory_lock(749187320001);\nCREATE SCHEMA IF NOT EXISTS finesa_local; REVOKE ALL ON SCHEMA finesa_local FROM PUBLIC;\nCREATE TABLE IF NOT EXISTS finesa_local.migrations(name text PRIMARY KEY, checksum text NOT NULL);\n";
  for (const name of files) {
    const source = readFileSync("/app/supabase/migrations/" + name, "utf8");
    const hashes = migrationChecksums(source);
    sql +=
      "SELECT EXISTS(SELECT 1 FROM finesa_local.migrations WHERE name='" +
      name +
      "') AS applied \\gset\n\\if :applied\n";
    sql +=
      "DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM finesa_local.migrations WHERE name='" +
      name +
      "' AND checksum IN (" +
      hashes.accepted.map((h) => "'" + h + "'").join(",") +
      ")) THEN RAISE EXCEPTION 'Migracion modificada: " +
      name +
      "'; END IF; END $$;\n\\else\nBEGIN;\n";
    sql +=
      source +
      "\nINSERT INTO finesa_local.migrations VALUES ('" +
      name +
      "','" +
      hashes.canonical +
      "');\nCOMMIT;\n\\endif\n";
  }
  sql +=
    "DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN CREATE PUBLICATION supabase_realtime; END IF; END $$;\n";
  for (const table of ["actas", "equipos"])
    sql +=
      "DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='" +
      table +
      "') THEN ALTER PUBLICATION supabase_realtime ADD TABLE public." +
      table +
      "; END IF; END $$;\n";
  sql += "NOTIFY pgrst, 'reload schema'; SELECT pg_advisory_unlock(749187320001);\n";
  psql(sql);
  console.log("Migraciones verificadas y aplicadas.");
}
function inventory() {
  const rows = JSON.parse(
    psql(
      "SELECT coalesce(json_agg(n), '[]'::json) FROM (SELECT schemaname, tablename FROM pg_tables WHERE schemaname='public' OR (schemaname='auth' AND tablename IN ('users','identities')) OR (schemaname='storage' AND tablename IN ('objects','buckets')) ORDER BY 1,2) n;",
      true,
    ),
  );
  const result = {};
  for (const row of rows) {
    const table =
      '"' +
      row.schemaname.replaceAll('"', '""') +
      '"."' +
      row.tablename.replaceAll('"', '""') +
      '"';
    result[row.schemaname + "." + row.tablename] = JSON.parse(
      psql(
        "SELECT json_build_object('count',count(*),'hash',md5(coalesce(string_agg(j::text, E'\\n' ORDER BY j::text),''))) FROM (SELECT to_jsonb(t) j FROM " +
          table +
          " t) s;",
        true,
      ),
    );
  }
  const output = getArg("--output", "/backup/records.json");
  writeFileSync(output, JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log("Recuentos y huellas de tablas guardados.");
}
async function hash(path) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}
const volumeRoles = ["db-data", "db-config", "storage-data"];
async function exportVolumes() {
  const dir = "/backup";
  if (existsSync(join(dir, "manifest.json"))) throw new Error("El respaldo ya existe.");
  const archives = [];
  for (const role of volumeRoles) {
    const path = join(dir, role + ".tar.gz");
    execFileSync("tar", ["-czf", path, "-C", "/source/" + role, "."]);
    chmodSync(path, 0o600);
    archives.push({ role, file: role + ".tar.gz", sha256: await hash(path) });
  }
  const configBackup = join(dir, "config");
  mkdirSync(configBackup, { mode: 0o700 });
  // Do not include unrelated experiments or older backups in an export.
  const files = existsSync(join(configDir, "supabase", ".env"))
    ? [
        "supabase/.env",
        "version.json",
        "lan.json",
        "ad.env",
        "smtp.env",
        "administrador-local.json",
      ]
    : ["supabase.env", "app.env", "ad-ca.pem", "tls", "nginx.conf", "allowed.geo", "telemetry"];
  for (const name of files) {
    if (!existsSync(join(configDir, name))) continue;
    if (name === "telemetry") {
      if (
        !lstatSync(join(configDir, name)).isDirectory() ||
        lstatSync(join(configDir, name)).isSymbolicLink()
      )
        throw new Error("El directorio de telemetría no es válido.");
      await configurationHashes(join(configDir, name));
    }
    mkdirSync(resolve(configBackup, name, ".."), { recursive: true, mode: 0o700 });
    cpSync(join(configDir, name), join(configBackup, name), { recursive: true, dereference: true });
  }
  const manifest = {
    format: 1,
    createdAt: new Date().toISOString(),
    architecture: "amd64",
    postgresImage: PG_IMAGE,
    postgresImageId: process.env.POSTGRES_IMAGE_ID,
    archives,
    recordsSha256: await hash(join(dir, "records.json")),
    configHashes: await configurationHashes(configBackup),
  };
  privateWrite(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log("Respaldo físico completo. Contiene secretos; transfiera por un canal seguro.");
}
async function restoreVolumes() {
  const dir = "/backup";
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (
    manifest.format !== 1 ||
    manifest.architecture !== "amd64" ||
    manifest.postgresImage !== PG_IMAGE ||
    !manifest.postgresImageId ||
    manifest.postgresImageId !== process.env.POSTGRES_IMAGE_ID
  )
    throw new Error("La imagen/arquitectura PostgreSQL no coincide con el respaldo.");
  if (!Array.isArray(manifest.archives) || manifest.archives.length !== 3)
    throw new Error("Manifiesto incompleto.");
  if (
    JSON.stringify(await configurationHashes(join(dir, "config"))) !==
    JSON.stringify(manifest.configHashes)
  )
    throw new Error("La configuración del respaldo no coincide con su manifiesto.");
  for (const role of volumeRoles) {
    const item = manifest.archives.find((a) => a.role === role);
    if (!item || item.file !== role + ".tar.gz" || readdirSync("/target/" + role).length)
      throw new Error("Restauración rechazada: volumen no vacío o archivo no válido.");
    const path = join(dir, item.file);
    if ((await hash(path)) !== item.sha256) throw new Error("Checksum incorrecto: " + role);
    const names = execFileSync("tar", ["-tzf", path], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    if (
      names
        .trim()
        .split("\n")
        .some((n) => n.startsWith("/") || n.split("/").includes(".."))
    )
      throw new Error("Ruta insegura en respaldo.");
    const details = execFileSync("tar", ["-tvzf", path], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    if (
      details
        .trim()
        .split("\n")
        .some((n) => !["-", "d"].includes(n[0]))
    )
      throw new Error(
        "El respaldo contiene enlaces o archivos especiales. Requiere revisión manual.",
      );
  }
  if ((await hash(join(dir, "records.json"))) !== manifest.recordsSha256)
    throw new Error("Recuentos alterados.");
  for (const role of volumeRoles)
    execFileSync("tar", [
      "-xzf",
      join(dir, role + ".tar.gz"),
      "--numeric-owner",
      "-C",
      "/target/" + role,
    ]);
  console.log(
    "Volúmenes restaurados. Inicie servicios y compare records.json antes de habilitar acceso.",
  );
}
async function configurationHashes(directory, prefix = "") {
  const files = {};
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const name = prefix + entry.name;
    if (entry.isDirectory())
      Object.assign(files, await configurationHashes(join(directory, entry.name), name + "/"));
    else if (entry.isFile()) files[name] = await hash(join(directory, entry.name));
    else throw new Error("La configuración contiene un enlace o archivo especial.");
  }
  return files;
}
function preflight() {
  render();
  const env = readEnv(join(configDir, "supabase.env"));
  const app = readEnv(join(configDir, "app.env"));
  const telemetry = validateTelemetryConfig(
    { ...env, OTEL_SERVICE_VERSION: env.RELEASE_TAG },
    { headersRoot: join(configDir, "telemetry") },
  );
  for (const file of ["tls/fullchain.pem", "tls/privkey.pem"])
    if (!existsSync(join(configDir, file)) || !statSync(join(configDir, file)).size)
      throw new Error("Falta el certificado: " + file);
  execFileSync("openssl", [
    "x509",
    "-in",
    join(configDir, "tls/fullchain.pem"),
    "-checkend",
    "604800",
    "-noout",
  ]);
  execFileSync("openssl", [
    "x509",
    "-in",
    join(configDir, "tls/fullchain.pem"),
    "-noout",
    "-checkhost",
    new URL(env.APP_ORIGIN).hostname,
  ]);
  const certificateKey = execFileSync("openssl", [
    "x509",
    "-in",
    join(configDir, "tls/fullchain.pem"),
    "-pubkey",
    "-noout",
  ]);
  const privateKeyPublic = execFileSync("openssl", [
    "pkey",
    "-in",
    join(configDir, "tls/privkey.pem"),
    "-pubout",
  ]);
  if (!certificateKey.equals(privateKeyPublic))
    throw new Error("La clave privada HTTPS no corresponde al certificado.");
  if (app.AD_ENABLED !== "true" || !app.AD_API_URL || !app.AD_AES_KEY || !app.AD_AES_IV)
    throw new Error("Configure la autenticación AD antes de producción.");
  validateProductionTransports(app);
  for (const key of ["AD_LDAP_URL", "AD_LDAP_BASE_DN", "AD_LDAP_BIND_DN", "AD_LDAP_PASSWORD"])
    if (!app[key]) throw new Error("Falta " + key);
  if (!statSync(join(configDir, "ad-ca.pem")).size) throw new Error("Falta CA corporativa LDAPS.");
  if (!app.ACTAS_SMTP_PASSWORD) throw new Error("Falta SMTP para enviar actas.");
  if (app.SUPABASE_SERVICE_ROLE_KEY !== env.SERVICE_ROLE_KEY)
    throw new Error("Las claves Supabase no corresponden.");
  console.log(
    telemetry
      ? "Telemetría configurada; este preflight no comprueba la conectividad con el colector."
      : "Telemetría desactivada.",
  );
  console.log(
    "Configuración completa. Falta validar conectividad y prueba funcional desde la red destino.",
  );
}
try {
  switch (process.argv[2]) {
    case "init":
      init();
      break;
    case "render":
      render();
      break;
    case "migrate":
      migrate();
      break;
    case "inventory":
      inventory();
      break;
    case "export-volumes":
      await exportVolumes();
      break;
    case "restore-volumes":
      await restoreVolumes();
      break;
    case "preflight":
      preflight();
      break;
    default:
      throw new Error(
        "Acción requerida: init, render, preflight, migrate, inventory, export-volumes, restore-volumes.",
      );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
