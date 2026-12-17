import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase, withServiceRole, withUser } from "../helpers/pglite";
import { asignarRol, crearUsuario } from "../helpers/fixtures";
const ADMIN = "c0000000-0000-4000-8000-000000000001";
const AUX = "c0000000-0000-4000-8000-000000000002";
const SID = "d0000000-0000-4000-8000-000000000001";
const OTHER = "d0000000-0000-4000-8000-000000000002";
const AUX_AD_SESSION = "d0000000-0000-4000-8000-000000000003";
let db: PGlite;
beforeAll(async () => {
  db = await createTestDatabase();
  await crearUsuario(db, ADMIN, "admin@test.local", "Admin");
  await asignarRol(db, ADMIN, "admin");
  await crearUsuario(db, AUX, "aux@test.local", "Auxiliar");
  await asignarRol(db, AUX, "auxiliar", ADMIN);
  await db.query(
    "insert into public.empleados(email, nombre,identificacion,owner_id) values ('empleado@finesa.com.co','Fixture AD','987654321',$1)",
    [ADMIN],
  );
  await db.query(
    "insert into storage.objects(bucket_id,name,owner) values ('facturas','fixture-ad.txt',$1)",
    [ADMIN],
  );
  await db.query("insert into public.ad_identidades(usuario_ad,user_id) values ('admin.test',$1)", [
    ADMIN,
  ]);
});
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec(
    "set request.jwt.claim.session_id = ''; update public.ad_politica set admin_obligatorio=true; update public.ad_identidades set activo=true; delete from auth.sessions;",
  );
  await db.query("insert into auth.sessions(id,user_id) values ($1,$2),($3,$4)", [
    SID,
    ADMIN,
    OTHER,
    AUX,
  ]);
});
const allowed = async () =>
  (await db.query<{ ok: boolean }>("select public.sesion_ad_autorizada() as ok")).rows[0]?.ok;
async function markAD() {
  await withServiceRole(db, () =>
    db.query("select public.registrar_sesion_ad($1,$2,'admin.test')", [SID, ADMIN]),
  );
}
async function asSession(user: string, sid: string, fn: () => Promise<void>) {
  await db.query("select set_config('request.jwt.claim.session_id',$1,false)", [sid]);
  try {
    await withUser(db, user, fn);
  } finally {
    await db.exec("set request.jwt.claim.session_id = ''");
  }
}
describe("Administrador obligatorio AD: defensa en base de datos", () => {
  it("bloquea sesiones locales, de recuperación y anteriores sin prueba AD", async () => {
    await asSession(ADMIN, SID, async () => {
      expect(await allowed()).toBe(false);
      expect((await db.query("select * from public.profiles")).rows).toEqual([]);
      expect((await db.query("select * from public.user_roles")).rows).toEqual([]);
      expect((await db.query("select * from public.empleados")).rows).toEqual([]);
      expect((await db.query("select * from storage.objects")).rows).toEqual([]);
      expect((await db.query("select public.is_active($1) as ok", [ADMIN])).rows).toEqual([
        { ok: false },
      ]);
      await expect(db.exec("select public.log_evento('LOGIN','local')")).rejects.toThrow(/AD/);
      await expect(
        db.query("select public.corregir_serie($1,'nueva','prueba')", [SID]),
      ).rejects.toThrow();
    });
  });
  it("permite una sesión registrada por el servidor y conserva su rol", async () => {
    await markAD();
    await asSession(ADMIN, SID, async () => {
      expect(await allowed()).toBe(true);
      expect((await db.query("select * from public.empleados")).rows).toHaveLength(1);
      expect((await db.query("select * from storage.objects")).rows).toHaveLength(1);
      expect((await db.query("select public.has_role($1,'admin') as ok", [ADMIN])).rows).toEqual([
        { ok: true },
      ]);
      expect(
        (await db.query("select id from public.profiles where id=$1", [ADMIN])).rows,
      ).toHaveLength(1);
    });
  });
  it("un usuario no puede marcar su sesión AD ni desactivar la política", async () => {
    await asSession(ADMIN, SID, async () => {
      await expect(
        db.query("select public.registrar_sesion_ad($1,$2,'admin.test')", [SID, ADMIN]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.exec("update public.ad_politica set admin_obligatorio=false"),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query(
          "insert into public.ad_sesiones(session_id,user_id,usuario_ad) values ($1,$2,'admin.test')",
          [SID, ADMIN],
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });
  it("rechaza una sesión que pertenece a otra cuenta, incluso al registrar con service_role", async () => {
    await withServiceRole(db, async () => {
      await expect(
        db.query("select public.registrar_sesion_ad($1,$2,'admin.test')", [OTHER, ADMIN]),
      ).rejects.toThrow(/no válida/);
    });
    await markAD();
    await asSession(ADMIN, OTHER, async () => {
      expect(await allowed()).toBe(false);
    });
  });
  it("desactivar la vinculación invalida también las sesiones AD existentes", async () => {
    await markAD();
    await db.exec("update public.ad_identidades set activo=false");
    await asSession(ADMIN, SID, async () => {
      expect(await allowed()).toBe(false);
    });
  });
  it("eliminar la sesión Auth elimina la autorización AD", async () => {
    await markAD();
    await db.query("delete from auth.sessions where id=$1", [SID]);
    expect((await db.query("select * from public.ad_sesiones")).rows).toEqual([]);
    await asSession(ADMIN, SID, async () => {
      expect(await allowed()).toBe(false);
    });
  });
  it("la renovación con el mismo session_id conserva la autorización, otra sesión no", async () => {
    await markAD();
    await asSession(ADMIN, SID, async () => {
      expect(await allowed()).toBe(true);
    });
    await asSession(ADMIN, SID, async () => {
      expect(await allowed()).toBe(true);
    });
    await asSession(ADMIN, "", async () => {
      expect(await allowed()).toBe(false);
    });
  });
  it("conserva el acceso de auxiliares y permite preparar la activación sin bloquear el servicio", async () => {
    await asSession(AUX, OTHER, async () => {
      expect(await allowed()).toBe(true);
    });
    await db.exec("update public.ad_politica set admin_obligatorio=false");
    await asSession(ADMIN, SID, async () => {
      expect(await allowed()).toBe(true);
    });
  });
});

describe("Auxiliar corporativo", () => {
  it("requiere AD aun con política admin desactivada, respeta permisos y falla cerrado al desvincular", async () => {
    await db.query("update public.profiles set acceso_ad_obligatorio=true where id=$1", [AUX]);
    await db.exec("update public.ad_politica set admin_obligatorio=false");
    await db.query("insert into public.ad_identidades(usuario_ad,user_id) values ('aux.test',$1)", [
      AUX,
    ]);
    try {
      await asSession(AUX, OTHER, async () => {
        expect(await allowed()).toBe(false);
        expect((await db.query("select * from public.empleados")).rows).toEqual([]);
      });
      // Cambiar la política del perfil revoca la sesión previa. El siguiente
      // ingreso corporativo debe crear una sesión Auth distinta y validarla en AD.
      expect((await db.query("select id from auth.sessions where id=$1", [OTHER])).rows).toEqual(
        [],
      );
      await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [AUX_AD_SESSION, AUX]);
      await withServiceRole(db, () =>
        db.query("select public.registrar_sesion_ad($1,$2,'aux.test')", [AUX_AD_SESSION, AUX]),
      );
      await asSession(AUX, AUX_AD_SESSION, async () => {
        expect(await allowed()).toBe(true);
        expect((await db.query("select public.has_role($1,'admin') as ok", [AUX])).rows).toEqual([
          { ok: false },
        ]);
        expect(
          (await db.query("select public.has_permiso($1,'equipos_editar') as ok", [AUX])).rows,
        ).toEqual([{ ok: false }]);
        await expect(
          db.query("update public.profiles set acceso_ad_obligatorio=false where id=$1", [AUX]),
        ).rejects.toThrow(/permission denied/);
      });
      await db.query("delete from public.ad_identidades where user_id=$1", [AUX]);
      await asSession(AUX, AUX_AD_SESSION, async () => {
        expect(await allowed()).toBe(false);
      });
    } finally {
      await db.query("delete from public.ad_identidades where user_id=$1", [AUX]);
      await db.query("update public.profiles set acceso_ad_obligatorio=false where id=$1", [AUX]);
    }
  });
});
