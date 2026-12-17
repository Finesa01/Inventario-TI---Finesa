import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase, withServiceRole, withUser } from "../helpers/pglite";
import { asignarRol, crearCatalogosBasicos, crearUsuario } from "../helpers/fixtures";

const OWNER = "ef000000-0000-4000-8000-000000000001";
const USER = "ef000000-0000-4000-8000-000000000002";
const OTHER = "ef000000-0000-4000-8000-000000000003";
const SESSION = "ef000000-0000-4000-8000-000000000004";
const bootstrap = readFileSync(
  new URL("../../deploy/platform/bootstrap-superadmin.sql", import.meta.url),
  "utf8",
);

describe("Inicialización explícita e idempotente de USRINVTI", () => {
  let db: PGlite;
  let acta: string;
  let auditIds: number[];
  let originalAudit: unknown[];
  let originalData: unknown[];
  const id = async (sql: string, args: unknown[] = []) =>
    (await db.query<{ id: string }>(sql, args)).rows[0]!.id;
  const snapshot = async () =>
    (
      await db.query(`select
    (select jsonb_agg(to_jsonb(a) order by id) from actas a) actas,
    (select jsonb_agg(to_jsonb(a) order by id) from acta_items a) items,
    (select jsonb_agg(to_jsonb(a) order by id) from equipos a) equipos,
    (select jsonb_agg(to_jsonb(a) order by id) from equipo_historial a) movimientos,
    (select jsonb_agg(to_jsonb(a) order by id) from storage.objects a) archivos`)
    ).rows;

  beforeEach(async () => {
    db = await createTestDatabase();
    await crearUsuario(db, USER, "servicios@finesa.com.co", "Usuario Inventario TI");
    await crearUsuario(db, OTHER, "otro@finesa.com.co", "Otra identidad");
    await asignarRol(db, USER, "admin", OWNER);
    await db.query("insert into ad_identidades(usuario_ad,user_id) values('usrinvti',$1)", [USER]);
    const cat = await crearCatalogosBasicos(db, OWNER);
    const employee = await id(
      "insert into empleados(nombre,identificacion,email,owner_id) values('Empleado','BOOT-1','empleado@finesa.com.co',$1) returning id",
      [OWNER],
    );
    const equipment = await id(
      "insert into equipos(serie,tipo_id,owner_id) values('BOOT-1',$1,$2) returning id",
      [cat.tipoId, OWNER],
    );
    acta = await withUser(db, USER, () =>
      id("select crear_acta($1,'entrega',$2) id", [
        employee,
        [{ equipo_id: equipment, direccion: "entrega" }],
      ]),
    );
    await db.query("update actas set tecnico_firma_path=$2 where id=$1", [
      acta,
      `${acta}/original.png`,
    ]);
    await db.query(
      "update actas set estado='firmada',firmado_at=now(),pdf_path=$2,pdf_hash=$3 where id=$1",
      [acta, `${acta}/original.pdf`, "f".repeat(64)],
    );
    await db.query("insert into storage.objects(bucket_id,name,owner) values('actas',$1,$2)", [
      `${acta}/original.pdf`,
      USER,
    ]);
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [SESSION, USER]);
    await withServiceRole(db, () =>
      db.query("select registrar_sesion_ad($1,$2,'usrinvti')", [SESSION, USER]),
    );
    originalData = await snapshot();
    originalAudit = (await db.query<{ id: number }>("select * from auditoria order by id")).rows;
    auditIds = originalAudit.map((row) => (row as { id: number }).id);
  });
  afterEach(async () => {
    await db?.close();
  });

  it("promueve solo la cuenta exacta y conserva propietarios, autores, firma y evidencia; repetir no revoca la nueva sesión", async () => {
    await db.exec(bootstrap);
    expect(
      (await db.query("select user_id,role,owner_id from user_roles where user_id=$1", [USER]))
        .rows,
    ).toEqual([{ user_id: USER, role: "superadmin", owner_id: OWNER }]);
    expect(
      (
        await db.query(
          "select nombre,email,acceso_ad_obligatorio,firma_path from profiles where id=$1",
          [USER],
        )
      ).rows,
    ).toEqual([
      {
        nombre: "Usuario Inventario TI",
        email: "servicios@finesa.com.co",
        acceso_ad_obligatorio: true,
        firma_path: `firmas-usuarios/${USER}.png`,
      },
    ]);
    expect((await db.query("select * from auth.sessions where user_id=$1", [USER])).rows).toEqual(
      [],
    );
    expect(await snapshot()).toEqual(originalData);
    expect(
      (await db.query("select * from auditoria where id=any($1) order by id", [auditIds])).rows,
    ).toEqual(originalAudit);
    expect(
      (
        await db.query(
          "select owner_id,accion from auditoria where accion='INICIALIZAR_SUPERADMIN'",
        )
      ).rows,
    ).toEqual([{ owner_id: OWNER, accion: "INICIALIZAR_SUPERADMIN" }]);
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [SESSION, USER]);
    await withServiceRole(db, () =>
      db.query("select registrar_sesion_ad($1,$2,'usrinvti')", [SESSION, USER]),
    );
    const afterFirst = (await db.query("select * from auditoria order by id")).rows;
    await db.exec(bootstrap);
    expect((await db.query("select id from auth.sessions where user_id=$1", [USER])).rows).toEqual([
      { id: SESSION },
    ]);
    expect((await db.query("select * from auditoria order by id")).rows).toEqual(afterFirst);
    expect(await snapshot()).toEqual(originalData);
  });

  it.each(["perfil", "auth", "otro_super", "ad_inactivo"])(
    "rechaza precondición inválida %s sin promover ni alterar datos",
    async (cause) => {
      if (cause === "perfil")
        await db.query("update profiles set email='incorrecto@finesa.com.co' where id=$1", [USER]);
      if (cause === "auth")
        await db.query("update auth.users set email='incorrecto@finesa.com.co' where id=$1", [
          USER,
        ]);
      if (cause === "otro_super")
        await db.query("insert into user_roles(user_id,role,owner_id) values($1,'superadmin',$2)", [
          OTHER,
          OWNER,
        ]);
      if (cause === "ad_inactivo")
        await db.query("update ad_identidades set activo=false where user_id=$1", [USER]);
      await expect(db.exec(bootstrap)).rejects.toThrow(/No se confirmó|otro superadministrador/);
      await db.exec("rollback");
      expect(
        (await db.query("select role,owner_id from user_roles where user_id=$1", [USER])).rows,
      ).toEqual([{ role: "admin", owner_id: OWNER }]);
      expect(await snapshot()).toEqual(originalData);
      expect(
        (await db.query("select id from auditoria where accion='INICIALIZAR_SUPERADMIN'")).rows,
      ).toEqual([]);
    },
  );
});
