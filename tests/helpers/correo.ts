import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { withServiceRole } from "./pglite";

export async function prepararCorreoPrueba(
  db: PGlite,
  acta: string,
  actor: string,
  token = randomBytes(32).toString("hex"),
) {
  await withServiceRole(db, async () => {
    await db.query("select preparar_correo_acta($1,$2,$3,$4)", [acta, actor, randomUUID(), token]);
    await db.query(
      "update acta_correos set estado='enviado',pdf_path=acta_id||'/pendiente.pdf',pdf_hash=$2 where token_id=(select id from tokens_firma where token_hash=encode(sha256(convert_to($1,'UTF8')),'hex'))",
      [token, "b".repeat(64)],
    );
  });
  return token;
}
