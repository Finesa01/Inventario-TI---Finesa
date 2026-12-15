// Schema-only allowlist. Never derive allowed identifiers from live SQL or request data.
import ts from "typescript";
import { readFileSync, writeFileSync } from "node:fs";

const source = ts.createSourceFile(
  "types.ts",
  readFileSync(new URL("../src/integrations/supabase/types.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const database = source.statements.find(
  (node) => ts.isTypeAliasDeclaration(node) && node.name.text === "Database",
);
const member = (type, name) =>
  type?.members?.find((node) => node.name?.getText(source) === name)?.type;
const publicSchema = member(database?.type, "public");
if (!publicSchema) throw new Error("No se encontró el esquema público tipado.");
const names = new Set(["public"]);
function add(name) {
  const value = name?.getText(source).replace(/^"(.*)"$/, "$1");
  if (value && /^[a-z_][a-z_0-9$]{0,62}$/.test(value)) names.add(value);
}
for (const table of member(publicSchema, "Tables").members) {
  add(table.name);
  for (const column of member(table.type, "Row")?.members ?? []) add(column.name);
}
for (const fn of member(publicSchema, "Functions").members) {
  add(fn.name);
  for (const argument of member(fn.type, "Args")?.members ?? []) add(argument.name);
  for (const column of member(fn.type, "Returns")?.members ?? []) add(column.name);
  for (const column of member(fn.type, "Returns")?.elementType?.members ?? []) add(column.name);
}
for (const type of member(publicSchema, "Enums").members) add(type.name);
const file = new URL("../deploy/platform/query-identifiers.mjs", import.meta.url);
writeFileSync(
  file,
  `// Generated from public schema metadata by scripts/generate-query-identifiers.mjs.\n// Values/records/SQL are never read. Review schema changes before regenerating.\nexport const queryIdentifiers = new Set(${JSON.stringify([...names].sort(), null, 2)});\n`,
);
console.log(`Catálogo estático generado: ${names.size} identificadores del esquema.`);
