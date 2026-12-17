import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase, withServiceRole, withUser } from "../helpers/pglite";
import { asignarRol, crearCatalogosBasicos, crearUsuario } from "../helpers/fixtures";

const OWNER = "ed000000-0000-4000-8000-000000000001";
const SUPER = "ed000000-0000-4000-8000-000000000002";
const ADMIN = "ed000000-0000-4000-8000-000000000003";
const ADMIN2 = "ed000000-0000-4000-8000-000000000004";
const AUX = "ed000000-0000-4000-8000-000000000005";
const NEW = "ed000000-0000-4000-8000-000000000006";
const OTHER = "ed000000-0000-4000-8000-000000000007";
const SUPER_SESSION = "ee000000-0000-4000-8000-000000000002";
const ADMIN_SESSION = "ee000000-0000-4000-8000-000000000003";
const ADMIN2_SESSION = "ee000000-0000-4000-8000-000000000004";

describe("Gobierno de cuentas separado de operación y auditoría", () => {
  let db: PGlite;
  let employee: string, equipment: string, acta: string, historicalEvent: number;
  let original: unknown[];
  const id = async (sql: string, args: unknown[] = []) =>
    (await db.query<{ id: string }>(sql, args)).rows[0]!.id;
  const asActor = async <T>(user: string, session: string, fn: () => Promise<T>) => {
    await db.query("select set_config('request.jwt.claim.session_id',$1,false)", [session]);
    try {
      return await withUser(db, user, fn);
    } finally {
      await db.exec("set request.jwt.claim.session_id=''");
    }
  };
  const asSuper = <T>(fn: () => Promise<T>) => asActor(SUPER, SUPER_SESSION, fn);
  async function denied(
    sql: string,
    args: unknown[] = [],
    pattern = /permission denied|Solo |inválid|ajeno|rol|row-level security/,
  ) {
    await db.exec("savepoint expected_denial");
    try {
      await expect(db.query(sql, args)).rejects.toThrow(pattern);
    } finally {
      await db.exec("rollback to expected_denial");
    }
  }
  const snapshot = async () =>
    (
      await db.query(`select
    (select jsonb_agg(to_jsonb(a) order by id) from actas a) actas,
    (select jsonb_agg(to_jsonb(a) order by id) from acta_items a) items,
    (select jsonb_agg(to_jsonb(a) order by id) from equipo_historial a) movimientos,
    (select jsonb_agg(to_jsonb(a) order by id) from storage.objects a) archivos`)
    ).rows;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.exec(
      "create table auth.refresh_tokens(id bigint generated always as identity, user_id text)",
    );
    for (const [user, name] of [
      [OWNER, "Autor anterior"],
      [SUPER, "Gobierno"],
      [ADMIN, "Admin A"],
      [ADMIN2, "Admin B"],
      [AUX, "Auxiliar"],
      [NEW, "Cuenta preparada"],
      [OTHER, "Otro inventario"],
    ]) {
      await crearUsuario(db, user!, `${name!.replaceAll(" ", "")}@finesa.com.co`, name!);
    }
    await asignarRol(db, OWNER, "auxiliar", OWNER);
    await db.query("update profiles set activo=false where id=$1", [OWNER]);
    await db.query("insert into user_roles(user_id,role,owner_id) values($1,'superadmin',$2)", [
      SUPER,
      OWNER,
    ]);
    await db.query("insert into ad_identidades(usuario_ad,user_id) values('super',$1)", [SUPER]);
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [SUPER_SESSION, SUPER]);
    await withServiceRole(db, () =>
      db.query("select registrar_sesion_ad($1,$2,'super')", [SUPER_SESSION, SUPER]),
    );
    for (const [user, name, session] of [
      [ADMIN, "admina", ADMIN_SESSION],
      [ADMIN2, "adminb", ADMIN2_SESSION],
    ]) {
      await withServiceRole(db, () =>
        db.query("select registrar_administrador($1,$2,$3)", [SUPER, user, name]),
      );
      await db.query("update profiles set firma_path=$2 where id=$1", [user, `firmas/${user}.png`]);
      await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [session, user]);
      await withServiceRole(db, () =>
        db.query("select registrar_sesion_ad($1,$2,$3)", [session, user, name]),
      );
      await db.query("insert into auth.refresh_tokens(user_id) values($1)", [user]);
    }
    await asignarRol(db, AUX, "auxiliar", OWNER);
    await asignarRol(db, OTHER, "admin", OTHER);
    const cat = await crearCatalogosBasicos(db, OWNER);
    employee = await id(
      "insert into empleados(nombre,identificacion,email,owner_id) values('Empleado','GOV-1','empleado@finesa.com.co',$1) returning id",
      [OWNER],
    );
    equipment = await id(
      "insert into equipos(serie,tipo_id,owner_id,created_by) values('GOV-1',$1,$2,$3) returning id",
      [cat.tipoId, OWNER, ADMIN],
    );
    acta = await asActor(ADMIN, ADMIN_SESSION, () =>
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
      "update actas set pdf_path=$2,pdf_hash=$3,estado='firmada',firmado_at=now() where id=$1",
      [acta, `${acta}/original.pdf`, "a".repeat(64)],
    );
    await db.query("insert into storage.objects(bucket_id,name,owner) values('actas',$1,$2)", [
      `${acta}/original.pdf`,
      ADMIN,
    ]);
    await db.exec("alter table auditoria disable trigger auditoria_fijar_owner");
    historicalEvent = (
      await db.query<{ id: number }>(
        "insert into auditoria(user_id,tabla,accion,detalle) values($1,'sesion','LOGIN','Histórico') returning id",
        [OWNER],
      )
    ).rows[0]!.id;
    await db.exec("alter table auditoria enable trigger auditoria_fijar_owner");
    await db.query(
      "insert into auditoria(user_id,tabla,accion,detalle) values($1,'sesion','LOGIN','Ajeno')",
      [OTHER],
    );
    original = await snapshot();
  });
  beforeEach(async () => {
    await db.exec("begin");
  });
  afterEach(async () => {
    await db.exec("rollback; reset role; set request.jwt.claim.session_id='' ");
  });
  afterAll(async () => {
    await db?.close();
  });

  it("único superadmin y roles exclusivos; varios administradores comparten ecosistema", async () => {
    expect(
      (
        await db.query(
          "select user_id from user_roles where role='admin' and owner_id=$1 order by user_id",
          [OWNER],
        )
      ).rows,
    ).toEqual([{ user_id: ADMIN }, { user_id: ADMIN2 }]);
    await denied(
      "insert into user_roles(user_id,role,owner_id) values($1,'superadmin',$2)",
      [NEW, OWNER],
      /un_solo_superadmin/,
    );
    await denied(
      "insert into user_roles(user_id,role,owner_id) values($1,'admin',$2)",
      [SUPER, OWNER],
      /solo puede tener un rol/,
    );
    await withServiceRole(db, () =>
      denied("update user_roles set role='admin' where user_id=$1", [SUPER], /SQL de confianza/),
    );
    await withServiceRole(db, () =>
      denied(
        "insert into user_roles(user_id,role,owner_id) values($1,'admin',$2)",
        [NEW, OWNER],
        /operación de gobierno/,
      ),
    );
    await asSuper(() =>
      denied("insert into user_roles(user_id,role,owner_id) values($1,'admin',$2)", [NEW, OWNER]),
    );
  });

  it("superadmin sin AD, vencido o suspendido falla cerrado aunque se quite el flag del perfil", async () => {
    expect(
      (await db.query("select acceso_ad_obligatorio from profiles where id=$1", [SUPER])).rows,
    ).toEqual([{ acceso_ad_obligatorio: false }]);
    await withUser(db, SUPER, async () => {
      expect(
        (await db.query("select ecosistema_superadmin() owner,sesion_ad_autorizada() ad")).rows,
      ).toEqual([{ owner: null, ad: false }]);
      expect((await db.query("select id from auditoria")).rows).toEqual([]);
    });
    await db.query("update ad_sesiones set created_at=now()-interval '8 hours' where user_id=$1", [
      SUPER,
    ]);
    await asSuper(async () => {
      expect((await db.query("select ecosistema_superadmin() owner")).rows).toEqual([
        { owner: null },
      ]);
    });
    await withServiceRole(db, () =>
      denied("select registrar_administrador($1,$2,'nuevo')", [SUPER, NEW], /sesión AD vigente/),
    );
    await db.query("update profiles set activo=false where id=$1", [SUPER]);
    await asSuper(async () => {
      expect((await db.query("select ecosistema_superadmin() owner")).rows).toEqual([
        { owner: null },
      ]);
    });
  });

  it("superadmin consulta únicamente auditoría propia y no tiene acceso operativo ni permisos", async () => {
    await asSuper(async () => {
      expect(
        (
          await db.query(
            "select ecosistema_superadmin() gobierno,my_owner_id() operativo,is_staff(auth.uid()) staff,has_permiso(auth.uid(),'equipos_editar') permiso",
          )
        ).rows,
      ).toEqual([{ gobierno: OWNER, operativo: null, staff: false, permiso: false }]);
      for (const table of [
        "empleados",
        "equipos",
        "equipo_historial",
        "actas",
        "acta_items",
        "catalogo_items",
        "storage.objects",
      ]) {
        expect((await db.query(`select * from ${table}`)).rows, table).toEqual([]);
      }
      expect(
        (await db.query("select id from auditoria where id=$1", [historicalEvent])).rows,
      ).toEqual([{ id: historicalEvent }]);
      expect((await db.query("select id from auditoria where detalle='Ajeno'")).rows).toEqual([]);
      expect((await db.query("select id from profiles where id=$1", [OWNER])).rows).toEqual([
        { id: OWNER },
      ]);
      await denied(
        "select crear_acta($1,'entrega','[]'::jsonb)",
        [employee],
        /permiso|autoriz|personal/i,
      );
      await denied(
        "insert into catalogo_items(tipo,nombre,owner_id) values('marca','Prohibida',$1)",
        [OWNER],
      );
    });
    await withServiceRole(db, () =>
      denied(
        "select reemplazar_permisos_usuario($1,ARRAY['equipos_editar'],$2)",
        [AUX, SUPER],
        /Solo administrador activo/,
      ),
    );
    await denied(
      "update empleados set user_id=$1 where id=$2",
      [SUPER, employee],
      /identidad administrativa/,
    );
  });

  it("admins operan y ven historiales y PDF, sin acceso a auditoría ni gobierno", async () => {
    for (const [user, session] of [
      [ADMIN, ADMIN_SESSION],
      [ADMIN2, ADMIN2_SESSION],
    ]) {
      await asActor(user!, session!, async () => {
        expect(
          (
            await db.query(
              "select my_owner_id() owner,ecosistema_superadmin() gobierno,has_permiso(auth.uid(),'equipos_editar') operar",
            )
          ).rows,
        ).toEqual([{ owner: OWNER, gobierno: null, operar: true }]);
        for (const table of ["equipos", "equipo_historial", "actas", "storage.objects"])
          expect((await db.query(`select * from ${table}`)).rows.length).toBeGreaterThan(0);
        expect((await db.query("select id from auditoria")).rows).toEqual([]);
        expect(
          (await db.query("select puede_ver_evento_auditoria($1) ok", [historicalEvent])).rows,
        ).toEqual([{ ok: false }]);
        await denied("select registrar_administrador($1,$2,'nuevo')", [SUPER, NEW]);
      });
      await withServiceRole(db, () =>
        db.query("select reemplazar_permisos_usuario($1,ARRAY['equipos_editar'],$2)", [AUX, user]),
      );
    }
    expect(await snapshot()).toEqual(original);
  });

  it("alta administrativa atómica vincula AD y propietario estable; conserva la evidencia y no copia firma", async () => {
    await db.query("update profiles set activo=false where id=$1", [NEW]);
    await withServiceRole(db, () =>
      db.query("select registrar_administrador($1,$2,'NUEVO')", [SUPER, NEW]),
    );
    expect(
      (await db.query("select role,owner_id from user_roles where user_id=$1", [NEW])).rows,
    ).toEqual([{ role: "admin", owner_id: OWNER }]);
    expect(
      (
        await db.query("select activo,acceso_ad_obligatorio,firma_path from profiles where id=$1", [
          NEW,
        ])
      ).rows,
    ).toEqual([{ activo: true, acceso_ad_obligatorio: true, firma_path: null }]);
    expect(
      (await db.query("select usuario_ad,activo from ad_identidades where user_id=$1", [NEW])).rows,
    ).toEqual([{ usuario_ad: "nuevo", activo: true }]);
    await asSuper(async () => {
      expect(
        (
          await db.query(
            "select user_id,owner_id from auditoria where accion='ADMIN_ALTA' and registro_id=$1",
            [NEW],
          )
        ).rows,
      ).toEqual([{ user_id: SUPER, owner_id: OWNER }]);
    });
    await withServiceRole(db, () =>
      denied("select registrar_administrador($1,$2,'nuevo')", [SUPER, NEW], /ya tiene/),
    );
    expect(await snapshot()).toEqual(original);
  });

  it("rechaza gestión por admin/auxiliar, identidades ligadas y suplantación mediante variables JWT", async () => {
    for (const actor of [ADMIN, ADMIN2, AUX, OTHER]) {
      await withServiceRole(db, () =>
        denied(
          "select registrar_administrador($1,$2,'nuevo')",
          [actor, NEW],
          /Solo superadministrador/,
        ),
      );
    }
    await withServiceRole(db, () =>
      denied("select registrar_administrador($1,$2,'aux')", [SUPER, AUX], /ya tiene/),
    );
    await withServiceRole(db, () =>
      denied("select registrar_administrador($1,$2,'super')", [SUPER, NEW], /ya tiene/),
    );
    await withUser(db, AUX, async () => {
      await db.exec("set request.jwt.claim.role='service_role'; set app.superadmin='true'");
      await denied(
        "select registrar_administrador($1,$2,'nuevo')",
        [SUPER, NEW],
        /permission denied/,
      );
      await denied(
        "select cambiar_estado_administrador($1,$2,false)",
        [SUPER, ADMIN],
        /permission denied/,
      );
    });
    expect((await db.query("select role from user_roles where user_id=$1", [NEW])).rows).toEqual(
      [],
    );
  });

  it("suspensión revoca Auth, refresh y AD; activar requiere nueva sesión y no cambia documentos", async () => {
    await withServiceRole(db, () =>
      db.query("select cambiar_estado_administrador($1,$2,false)", [SUPER, ADMIN]),
    );
    for (const table of ["auth.sessions", "auth.refresh_tokens", "ad_sesiones"])
      expect(
        (await db.query(`select * from ${table} where user_id::text=$1`, [ADMIN])).rows,
      ).toEqual([]);
    await asActor(ADMIN, ADMIN_SESSION, async () => {
      expect((await db.query("select my_owner_id() owner")).rows).toEqual([{ owner: null }]);
      expect((await db.query("select id from equipos")).rows).toEqual([]);
    });
    await withServiceRole(db, () =>
      db.query("select cambiar_estado_administrador($1,$2,true)", [SUPER, ADMIN]),
    );
    await asActor(ADMIN, ADMIN_SESSION, async () => {
      expect((await db.query("select sesion_ad_autorizada() ok")).rows).toEqual([{ ok: false }]);
    });
    expect(await snapshot()).toEqual(original);
    expect(
      (await db.query("select tecnico_id,tecnico_firma_path from actas where id=$1", [acta])).rows,
    ).toEqual([{ tecnico_id: ADMIN, tecnico_firma_path: `${acta}/original.png` }]);
  });

  it("no cambia superiores, auxiliares ni administradores ajenos", async () => {
    for (const target of [SUPER, AUX, OTHER]) {
      await withServiceRole(db, () =>
        denied("select cambiar_estado_administrador($1,$2,false)", [SUPER, target]),
      );
    }
    await withServiceRole(db, () =>
      denied(
        "select cambiar_estado_administrador($1,$2,false)",
        [ADMIN, ADMIN2],
        /Solo superadministrador/,
      ),
    );
  });

  it("cambiar el rol o propietario revoca sesiones sin reutilizar la identidad histórica", async () => {
    await db.query("update user_roles set role='auxiliar' where user_id=$1", [ADMIN]);
    expect((await db.query("select id from auth.sessions where user_id=$1", [ADMIN])).rows).toEqual(
      [],
    );
    expect(
      (await db.query("select id from auth.refresh_tokens where user_id=$1", [ADMIN])).rows,
    ).toEqual([]);
    expect(await snapshot()).toEqual(original);
  });

  it("configuración del ecosistema desactivada por defecto y compartida por administradores", async () => {
    const read = (actor: string | null) =>
      withServiceRole(db, () =>
        db.query("select leer_portal_empleados_activo($1) activo", [actor]),
      );
    expect((await read(null)).rows).toEqual([{ activo: false }]);
    await withServiceRole(db, () =>
      db.query("select guardar_portal_empleados_activo($1,true)", [ADMIN]),
    );
    expect((await read(ADMIN2)).rows).toEqual([{ activo: true }]);
    expect((await read(null)).rows).toEqual([{ activo: true }]);
    expect((await read(OTHER)).rows).toEqual([{ activo: false }]);
    await withServiceRole(db, () =>
      denied("select guardar_portal_empleados_activo($1,true)", [SUPER], /Solo administrador/),
    );
    await asSuper(() => denied("select * from configuracion_ecosistema", [], /permission denied/));
  });
});
