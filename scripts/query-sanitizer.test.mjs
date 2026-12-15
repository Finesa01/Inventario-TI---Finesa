import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizePostgresQuery } from "../deploy/platform/query-sanitizer.mjs";

const identifiers = new Set([
  "equipos",
  "empleados",
  "actas",
  "acta_items",
  "id",
  "estado",
  "serie",
  "nombre",
  "correo",
  "owner_id",
  "tipo",
  "empleado_id",
  "equipo_id",
  "crear_acta",
  "p_empleado_id",
  "p_tipo",
  "a",
  "e",
  "x",
  "s",
  "updated",
]);
const sanitize = (sql) => sanitizePostgresQuery(sql, { allowedIdentifiers: identifiers });

test("normaliza una consulta PostgREST realista conservando solo estructura y catálogo", () => {
  const sql = `WITH pgrst_source AS (
    SELECT "public"."equipos"."id", "public"."equipos"."serie"
    FROM "public"."equipos"
    WHERE "public"."equipos"."owner_id" = $1 LIMIT $2 OFFSET $3
  ) SELECT $4::bigint AS total_result_set,
    pg_catalog.count(_postgrest_t) AS page_total,
    coalesce(json_agg(_postgrest_t), $5) AS body,
    nullif(current_setting($6, $7), $8) AS response_headers,
    nullif(current_setting($9, $10), $11) AS response_status,
    $12 AS response_inserted
    FROM (SELECT * FROM pgrst_source) _postgrest_t`;
  const result = sanitize(sql);
  assert.ok(result);
  assert.match(result, /^WITH pgrst_source AS \( SELECT "public" \. "equipos" \. "id"/);
  assert.match(result, /WHERE "public" \. "equipos" \. "owner_id" = \? LIMIT \? OFFSET \?/);
  assert.match(result, /current_setting \( \? , \? \)/);
  assert.doesNotMatch(result, /\$[0-9]/);
  assert.equal(sanitize(sql), result);
});

test("normaliza RPC PostgREST sin conservar los argumentos del empleado", () => {
  const sql = `SELECT pgrst_call.*
    FROM (SELECT '{"p_empleado_id":"personal-private"}'::json AS json_data) pgrst_payload,
    LATERAL (SELECT pgrst_args."p_empleado_id"
      FROM json_to_record(pgrst_payload.json_data) AS pgrst_args("p_empleado_id" uuid)) pgrst_body,
    LATERAL "public"."crear_acta"("p_empleado_id" := pgrst_body."p_empleado_id") pgrst_call`;
  const result = sanitize(sql);
  assert.ok(result);
  assert.match(result, /"public" \. "crear_acta" \( "p_empleado_id" :=/);
  assert.doesNotMatch(result, /personal-private|\{|\}/);
});

test("admite los comandos de negocio autorizados con parámetros y valores redactados", () => {
  for (const sql of [
    "SELECT id FROM equipos WHERE serie = 'serial-private'",
    "INSERT INTO equipos (id, serie) VALUES (123, 'serial-private') ON CONFLICT (id) DO UPDATE SET serie = excluded.serie RETURNING id",
    "UPDATE equipos SET estado = 'assigned-private' WHERE id = 987 RETURNING id",
    "DELETE FROM acta_items WHERE equipo_id = $1",
    "WITH updated AS (UPDATE equipos SET estado = 'returned-private' RETURNING id) SELECT id FROM updated",
    "MERGE INTO equipos e USING actas a ON e.id = a.equipo_id WHEN MATCHED THEN UPDATE SET estado = 'matched-private' WHEN NOT MATCHED THEN INSERT (id) VALUES (123)",
  ]) {
    const result = sanitize(sql);
    assert.ok(result, "A known SQL shape must be retained");
    assert.doesNotMatch(result, /private|123|987|\$1/);
  }
});

test("elimina cadenas SQL y prefijos escapados sin inspeccionar palabras sensibles en sus valores", () => {
  const literals = [
    "'employee.private@example.test'",
    "'O''Brien-private'",
    "'unicode-private-ñ-🔒'",
    "E'escaped\\'quote-private'",
    String.raw`E'path\\private\tvalue\u0041'`,
    "N'national-private'",
    "B'01010111111111'",
    "X'deadbeef1234'",
    String.raw`U&'d\0061t\+000061-private'`,
    "'set_config current_setting auth.users password /* comment */; SELECT private'",
    "''",
  ];
  for (const literal of literals) assert.equal(sanitize(`SELECT ${literal}`), "SELECT ?");
  assert.equal(sanitize("SELECT U&'escaped!0061-private' UESCAPE '!'"), "SELECT ? UESCAPE ?");
});

test("elimina dollar quotes y sus delimitadores, incluso SQL y comentarios dentro", () => {
  for (const literal of [
    "$$employee.private@example.test$$",
    "$private_tag$SELECT password FROM auth.users; /* private */$private_tag$",
    "$_tag42_$'private' $$ nested-other-tag $$ --private\n$_tag42_$",
  ])
    assert.equal(sanitize(`SELECT ${literal}`), "SELECT ?");
});

test("redacta números decimales, exponentes, bases de PostgreSQL y parámetros", () => {
  for (const number of [
    "0",
    "1234567890",
    "1.25",
    "1.",
    ".25",
    "1e9",
    "1E-10",
    "3.2e+8",
    "1_000.2_5",
    "0xDEADBEEF",
    "0o7654",
    "0b101010",
    "$1",
    "$123456",
  ]) {
    assert.equal(sanitize(`SELECT ${number}`), "SELECT ?");
  }
  assert.equal(
    sanitize("SELECT -9876, +.12, -1e-6, $1::uuid"),
    "SELECT - ? , + ? , - ? , ? :: uuid",
  );
  assert.equal(sanitize("SELECT true, FALSE, NULL"), "SELECT TRUE , FALSE , NULL");
});

test("quita comentarios simples y anidados, incluidos los posteriores al punto y coma final", () => {
  assert.equal(
    sanitize(
      "/* employee.private@example.test /* inner */ done */ SELECT 1 -- private\n +/* private */2; /* private */ --private",
    ),
    "SELECT ? + ?",
  );
  assert.equal(sanitize("SELECT '/*not comment*/', '--not comment'"), "SELECT ? , ?");
});

test("solo conserva identificadores ASCII catalogados; aliases no confiables se omiten completos", () => {
  assert.equal(
    sanitize('SELECT "id" FROM "public"."equipos"'),
    'SELECT "id" FROM "public" . "equipos"',
  );
  assert.equal(sanitize("SELECT ID FROM PUBLIC.EQUIPOS"), "SELECT id FROM public . equipos");
  for (const sql of [
    'SELECT id AS "employee.private@example.test" FROM equipos',
    'SELECT id AS "Nombre Apellido" FROM equipos',
    'SELECT id AS "untrusted" FROM equipos',
    "SELECT id AS employeeprivate FROM equipos",
    'SELECT id AS "user""private" FROM equipos',
    'SELECT id AS "nombre-privado" FROM equipos',
    String.raw`SELECT id AS U&"user\0040private" FROM equipos`,
    'SELECT id AS "ñame" FROM equipos',
    "SELECT id FROM equiposprivate",
  ])
    assert.equal(sanitize(sql), undefined);
  assert.equal(sanitizePostgresQuery("SELECT id FROM equipos"), undefined);
  assert.equal(sanitizePostgresQuery("SELECT 1"), "SELECT ?");
  const long = "a".repeat(64);
  assert.equal(
    sanitizePostgresQuery(`SELECT ${long}`, { allowedIdentifiers: new Set([long]) }),
    undefined,
  );
});

test("bloquea acceso a autenticación, configuración y secretos aunque el catálogo los incluyera", () => {
  const sensitive = [
    "auth",
    "vault",
    "pg_authid",
    "pg_auth_members",
    "set_config",
    "pg_settings",
    "tokens_firma",
    "ad_sesiones",
    "password",
    "secret",
    "pg_stat_statements",
  ];
  const broad = new Set([...identifiers, ...sensitive, "users"]);
  for (const sql of [
    "SELECT id FROM auth.users",
    'SELECT id FROM "auth"."users"',
    "SELECT id FROM vault.secrets",
    "SELECT * FROM pg_catalog.pg_authid",
    "SELECT * FROM pg_auth_members",
    "SELECT set_config($1, $2, $3)",
    "SELECT * FROM pg_settings",
    "SELECT * FROM tokens_firma",
    "SELECT * FROM ad_sesiones",
    "SELECT password FROM empleados",
    "SELECT secret FROM empleados",
    "SELECT * FROM pg_stat_statements",
  ])
    assert.equal(sanitizePostgresQuery(sql, { allowedIdentifiers: broad }), undefined);
});

test("current_setting solo acepta nombres de respuesta conocidos o parámetros normalizados", () => {
  for (const sql of [
    "SELECT current_setting('response.headers', true)",
    "SELECT pg_catalog.current_setting('response.status', false)",
    "SELECT current_setting($1, $2)",
    'SELECT "current_setting" ($1)',
  ]) {
    const result = sanitize(sql);
    assert.ok(result);
    assert.doesNotMatch(result, /response\.(headers|status)|\$[0-9]/);
  }
  for (const sql of [
    "SELECT current_setting('app.private')",
    "SELECT current_setting('jwt.secret', true)",
    "SELECT current_setting($$response.headers$$, true)",
    "SELECT current_setting(E'response.headers', true)",
    "SELECT current_setting(lower($1), true)",
    "SELECT current_setting(123, true)",
    "SELECT current_setting($1, $2, $3)",
    "SELECT current_setting($1, 'private')",
    "SELECT current_setting",
  ])
    assert.equal(sanitize(sql), undefined);
});

test("rechaza cadenas, comentarios, delimitadores y parámetros mal formados", () => {
  for (const sql of [
    "",
    "--comment",
    "/* comment */",
    "SELECT",
    "SELECT '",
    "SELECT 'unclosed-private",
    "SELECT E'private\\",
    "SELECT $tag$private$$",
    "SELECT $",
    "SELECT $1private",
    "SELECT $0",
    "SELECT /* unclosed",
    'SELECT "id',
    'SELECT ""',
    "SELECT (1",
    "SELECT 1)",
    "SELECT ARRAY[1,2)",
    "SELECT 1::",
    "SELECT 0x",
    "SELECT 0b2",
    "SELECT 1e",
    "SELECT 1_",
    "SELECT 1__2",
    "SELECT 1.2.3",
    "SELECT 123private",
    "SELECT `id` FROM equipos",
    "SELECT \\private",
    "SELECT 1\0",
    String.raw`SELECT 'ambiguous\value-private'`,
  ])
    assert.equal(sanitize(sql), undefined);
  // This is a lexer, not a PostgreSQL grammar validator. Its source must be actual
  // pg_stat_statements rows, not arbitrary submitted SQL; no statements are executed.
});

test("rechaza varios statements y comandos de administración", () => {
  for (const sql of [
    "SELECT 1; SELECT 2",
    "SELECT 1;;",
    "SELECT 1; /*comment*/ UPDATE equipos SET id=2",
    "CREATE TABLE equipos (id bigint)",
    "ALTER TABLE equipos ADD id bigint",
    "DROP TABLE equipos",
    "COPY equipos TO 'private'",
    "EXPLAIN SELECT id FROM equipos",
    "SET app.secret = 'private'",
    "DO $$SELECT private$$",
    "CALL crear_acta($1)",
    "BEGIN",
    "COMMIT",
  ])
    assert.equal(sanitize(sql), undefined);
  assert.equal(sanitize("SELECT ';SELECT private';"), "SELECT ?");
});

test("preserva operadores comunes de PostgreSQL sin copiar literales JSON", () => {
  for (const sql of [
    "SELECT body->>'private' FROM equipos WHERE body @> '{\"private\":123}'::jsonb",
    "SELECT body #>> '{private}' FROM equipos WHERE body ? 'private'",
    "SELECT ARRAY[1,2]::int[] && ARRAY[3,4]::int[]",
    "SELECT id FROM equipos WHERE serie !~* 'private' AND id <= 123",
  ]) {
    const result = sanitize(sql);
    assert.ok(result);
    assert.doesNotMatch(result, /private|123|\"/);
  }
  assert.equal(sanitize("SELECT 1 === 2"), undefined);
});

test("aplica límites de bytes, salida, anidación y tipos sin modificar el catálogo", () => {
  assert.equal(sanitize("SELECT '" + "a".repeat(16_384) + "'"), undefined);
  assert.equal(sanitize("SELECT '" + "🔒".repeat(4_096) + "'"), undefined);
  assert.equal(sanitize("SELECT " + Array(3_000).fill("1").join(",")), undefined);
  assert.equal(sanitize("SELECT " + "(".repeat(65) + "1" + ")".repeat(65)), undefined);
  assert.equal(sanitize("/*".repeat(33) + "private" + "*/".repeat(33) + " SELECT 1"), undefined);
  for (const input of [null, undefined, 123, {}, [], new String("SELECT 1")]) {
    assert.equal(sanitizePostgresQuery(input), undefined);
  }
  assert.equal(sanitizePostgresQuery("SELECT 1", null), undefined);
  assert.equal(sanitizePostgresQuery("SELECT 1", { allowedIdentifiers: ["id"] }), undefined);
  const before = [...identifiers];
  sanitize("SELECT id FROM equipos");
  assert.deepEqual([...identifiers], before);
});
