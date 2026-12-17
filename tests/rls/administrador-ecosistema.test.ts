import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase, withServiceRole, withUser } from "../helpers/pglite";
import {
  asignarRol,
  concederPermiso,
  crearCatalogosBasicos,
  crearUsuario,
} from "../helpers/fixtures";

const PREVIOUS = "da000000-0000-4000-8000-000000000001";
const ADMIN = "da000000-0000-4000-8000-000000000002";
const AUX = "da000000-0000-4000-8000-000000000003";
const OTHER_AUX = "da000000-0000-4000-8000-000000000004";
const OTHER_OWNER = "da000000-0000-4000-8000-000000000005";
const NEW_AUX = "da000000-0000-4000-8000-000000000006";
const OLD_SESSION = "db000000-0000-4000-8000-000000000001";
const SESSION = "db000000-0000-4000-8000-000000000002";

describe("Cambio de administrador conservando el ecosistema y sus autores", () => {
  let db: PGlite;
  let empleado: string;
  let pending: string;
  let signed: string;
  let auditIds: number[];
  let historicalAudit: unknown[];
  let historicalData: unknown[];
  let legacyEvent: number;

  async function id(sql: string, args: unknown[] = []) {
    return (await db.query<{ id: string }>(sql, args)).rows[0]!.id;
  }

  async function asSession<T>(user: string, session: string, fn: () => Promise<T>) {
    await db.query("select set_config('request.jwt.claim.session_id',$1,false)", [session]);
    try {
      return await withUser(db, user, fn);
    } finally {
      await db.exec("set request.jwt.claim.session_id = ''");
    }
  }

  const asAdmin = <T>(fn: () => Promise<T>) => asSession(ADMIN, SESSION, fn);
  const permissions = (actor: string, user = AUX, values = ["equipos_editar"]) =>
    withServiceRole(db, () =>
      db.query("select public.reemplazar_permisos_usuario($1,$2,$3)", [user, values, actor]),
    );
  const prepare = (actor: string) =>
    withServiceRole(db, () =>
      db.query<{ r: { nuevo: boolean; envio: { id: string; actor_id: string } } }>(
        "select public.preparar_correo_acta($1,$2,$3,$4) r",
        [pending, actor, randomUUID(), randomBytes(32).toString("hex")],
      ),
    );
  const dataSnapshot = async () =>
    (
      await db.query(`select
        (select jsonb_agg(to_jsonb(a) order by id) from actas a) actas,
        (select jsonb_agg(to_jsonb(a) order by id) from acta_items a) items,
        (select jsonb_agg(to_jsonb(a) order by id) from empleados a) empleados,
        (select jsonb_agg(to_jsonb(a) order by id) from equipos a) equipos,
        (select jsonb_agg(to_jsonb(a) order by id) from equipo_historial a) movimientos,
        (select jsonb_agg(to_jsonb(a) order by id) from storage.objects a) archivos`)
    ).rows;

  beforeEach(async () => {
    db = await createTestDatabase();
    for (const [user, name] of [
      [PREVIOUS, "Administrador anterior"],
      [ADMIN, "Administrador nuevo"],
      [AUX, "Auxiliar existente"],
      [OTHER_AUX, "Auxiliar de otro ecosistema"],
      [NEW_AUX, "Auxiliar nuevo"],
    ]) {
      await crearUsuario(db, user!, `${user}@example.test`, name!);
    }
    await asignarRol(db, PREVIOUS, "admin");
    await asignarRol(db, AUX, "auxiliar", PREVIOUS);
    await asignarRol(db, OTHER_AUX, "auxiliar", OTHER_OWNER);
    await concederPermiso(db, AUX, "empleados_editar");
    const cat = await crearCatalogosBasicos(db, PREVIOUS);
    empleado = await id(
      "insert into empleados(nombre,identificacion,email,owner_id) values('Empleado','ADM-1','fixture@finesa.com.co',$1) returning id",
      [PREVIOUS],
    );
    await db.query(
      "insert into empleados(nombre,identificacion,email,owner_id) values('Ajeno','ADM-2','fixture.otro@finesa.com.co',$1)",
      [OTHER_OWNER],
    );
    for (const state of ["firmada", "pendiente"]) {
      const equipment = await id(
        "insert into equipos(serie,tipo_id,owner_id,created_by) values($1,$2,$3,$3) returning id",
        [`ADMIN-${state}`, cat.tipoId, PREVIOUS],
      );
      const acta = await withUser(db, PREVIOUS, () =>
        id("select crear_acta($1,'entrega',$2) id", [
          empleado,
          [{ equipo_id: equipment, direccion: "entrega" }],
        ]),
      );
      await db.query("update actas set tecnico_firma_path=$2 where id=$1", [
        acta,
        `${acta}/firma-original.png`,
      ]);
      if (state === "firmada") {
        signed = acta;
        await db.query(
          "update actas set estado='firmada',firmado_at=now(),pdf_path=$2,pdf_hash=$3 where id=$1",
          [acta, `${acta}/original.pdf`, "a".repeat(64)],
        );
        await db.query("insert into storage.objects(bucket_id,name,owner) values('actas',$1,$2)", [
          `${acta}/original.pdf`,
          PREVIOUS,
        ]);
      } else pending = acta;
    }
    // Emula una fila anterior a la introducción de owner_id, solo en esta base aislada.
    await db.exec("alter table auditoria disable trigger auditoria_fijar_owner");
    legacyEvent = (
      await db.query<{ id: number }>(
        "insert into auditoria(user_id,tabla,accion,detalle) values($1,'sesion','LOGIN','Evento histórico') returning id",
        [PREVIOUS],
      )
    ).rows[0]!.id;
    await db.exec("alter table auditoria enable trigger auditoria_fijar_owner");
    await db.query(
      "insert into auditoria(user_id,tabla,accion,detalle) values($1,'sesion','LOGIN','Evento ajeno')",
      [OTHER_AUX],
    );
    await db.query(
      "insert into ad_identidades(usuario_ad,user_id) values('anterior',$1),('nuevo',$2)",
      [PREVIOUS, ADMIN],
    );
    await db.query("update profiles set acceso_ad_obligatorio=true where id in ($1,$2)", [
      PREVIOUS,
      ADMIN,
    ]);
    await db.exec("update ad_politica set admin_obligatorio=true");
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [OLD_SESSION, PREVIOUS]);
    await withServiceRole(db, () =>
      db.query("select registrar_sesion_ad($1,$2,'anterior')", [OLD_SESSION, PREVIOUS]),
    );
    historicalData = await dataSnapshot();
    historicalAudit = (await db.query<{ id: number }>("select * from auditoria order by id")).rows;
    auditIds = historicalAudit.map((row) => (row as { id: number }).id);

    // Simula el cambio operativo autorizado: nueva identidad, mismo ecosistema.
    await db.exec("begin");
    try {
      await db.query("update user_roles set role='auxiliar',owner_id=$1 where user_id=$1", [
        PREVIOUS,
      ]);
      await db.query("update profiles set activo=false where id=$1", [PREVIOUS]);
      await db.query("update ad_identidades set activo=false where user_id=$1", [PREVIOUS]);
      await db.query("delete from user_permisos where user_id=$1", [PREVIOUS]);
      await db.query("delete from auth.sessions where user_id=$1", [PREVIOUS]);
      await db.query("insert into user_roles(user_id,role,owner_id) values($1,'admin',$2)", [
        ADMIN,
        PREVIOUS,
      ]);
      await db.exec("commit");
    } catch (error) {
      await db.exec("rollback");
      throw error;
    }
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [SESSION, ADMIN]);
    await withServiceRole(db, () =>
      db.query("select registrar_sesion_ad($1,$2,'nuevo')", [SESSION, ADMIN]),
    );
  });

  afterEach(async () => {
    await db?.close();
  });

  it("el administrador accede al ecosistema conservado, sin recibir la firma del anterior", async () => {
    expect(
      (await db.query("select user_id,owner_id from user_roles where role='admin'")).rows,
    ).toEqual([{ user_id: ADMIN, owner_id: PREVIOUS }]);
    await asAdmin(async () => {
      expect((await db.query("select my_owner_id() owner")).rows).toEqual([{ owner: PREVIOUS }]);
      expect((await db.query("select id from empleados")).rows).toEqual([{ id: empleado }]);
      const roles = (await db.query<{ user_id: string }>("select user_id from user_roles")).rows;
      expect(roles.map((row) => row.user_id).sort()).toEqual([PREVIOUS, ADMIN, AUX].sort());
      expect(
        (await db.query("select permiso from user_permisos where user_id=$1", [AUX])).rows,
      ).toEqual([{ permiso: "empleados_editar" }]);
      expect((await db.query("select firma_path from profiles where id=$1", [ADMIN])).rows).toEqual(
        [{ firma_path: null }],
      );
      await expect(
        db.query("select crear_acta($1,'entrega',$2)", [empleado, [{ equipo_id: randomUUID() }]]),
      ).rejects.toThrow(/firma/i);
    });
    await db.query("update profiles set firma_path=$2 where id=$1", [
      ADMIN,
      `firmas-usuarios/${ADMIN}.png`,
    ]);
    await asAdmin(async () => {
      const type = await id("select id from catalogo_items where tipo='tipo_equipo' limit 1");
      const equipment = await id(
        "insert into equipos(tipo_id,serie) values($1,'ADMIN-NUEVO') returning id",
        [type],
      );
      const acta = await id("select crear_acta($1,'entrega',$2) id", [
        empleado,
        [{ equipo_id: equipment, direccion: "entrega" }],
      ]);
      expect(
        (await db.query("select tecnico_id,tecnico_nombre,owner_id from actas where id=$1", [acta]))
          .rows,
      ).toEqual([{ tecnico_id: ADMIN, tecnico_nombre: "Administrador nuevo", owner_id: PREVIOUS }]);
      expect(
        (await db.query("select created_by,owner_id from equipos where id=$1", [equipment])).rows,
      ).toEqual([{ created_by: ADMIN, owner_id: PREVIOUS }]);
    });
  });

  it("el alta y los permisos de auxiliares usan el ecosistema; la auditoría registra al actor nuevo", async () => {
    // El servidor inserta el rol únicamente después de verificar esAdmin y my_owner_id.
    await withServiceRole(db, () =>
      db.query("insert into user_roles(user_id,role,owner_id) values($1,'auxiliar',$2)", [
        NEW_AUX,
        PREVIOUS,
      ]),
    );
    await permissions(ADMIN, NEW_AUX, ["equipos_editar", "estadisticas_ver"]);
    await permissions(ADMIN, AUX, ["empleados_editar", "actas_entrega"]);
    await asAdmin(async () => {
      expect(
        (await db.query("select owner_id from user_roles where user_id=$1", [NEW_AUX])).rows,
      ).toEqual([{ owner_id: PREVIOUS }]);
      expect(
        (
          await db.query(
            "select user_id,owner_id from auditoria where accion='PERMISOS' order by id",
          )
        ).rows,
      ).toEqual([]); // Auditoría reservada al superadministrador.
    });
    expect(
      (await db.query("select user_id,owner_id from auditoria where accion='PERMISOS' order by id"))
        .rows,
    ).toEqual([
      { user_id: ADMIN, owner_id: PREVIOUS },
      { user_id: ADMIN, owner_id: PREVIOUS },
    ]);
    await withUser(db, NEW_AUX, async () => {
      expect((await db.query("select my_owner_id() owner")).rows).toEqual([{ owner: PREVIOUS }]);
      expect(
        (await db.query("select has_permiso($1,'equipos_editar') ok", [NEW_AUX])).rows,
      ).toEqual([{ ok: true }]);
      expect((await db.query("select user_id from user_roles")).rows).toEqual([
        { user_id: NEW_AUX },
      ]);
      expect((await db.query("select * from auditoria")).rows).toEqual([]);
    });
  });

  it("rechaza gestión de permisos por auxiliares, por el anterior y sobre otro ecosistema", async () => {
    for (const actor of [AUX, OTHER_AUX, PREVIOUS]) {
      await expect(permissions(actor)).rejects.toThrow(/Solo administrador activo/);
    }
    await expect(permissions(ADMIN, OTHER_AUX)).rejects.toThrow(/ajeno al ecosistema/);
    await withUser(db, AUX, async () => {
      await expect(
        db.query("select reemplazar_permisos_usuario($1,ARRAY['equipos_editar'],$2)", [AUX, ADMIN]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query("insert into user_roles(user_id,role,owner_id) values($1,'auxiliar',$2)", [
          NEW_AUX,
          PREVIOUS,
        ]),
      ).rejects.toThrow(/permission denied/);
    });
    await asAdmin(async () => {
      await expect(
        db.query("insert into user_roles(user_id,role,owner_id) values($1,'admin',$2)", [
          NEW_AUX,
          PREVIOUS,
        ]),
      ).rejects.toThrow(/permission denied/);
    });
    // SQL de confianza admite ahora otro administrador del mismo ecosistema.
    await db.query("insert into user_roles(user_id,role,owner_id) values($1,'admin',$2)", [
      NEW_AUX,
      PREVIOUS,
    ]);
  });

  it("revoca la sesión anterior sin borrar su identidad histórica", async () => {
    expect((await db.query("select * from ad_sesiones where user_id=$1", [PREVIOUS])).rows).toEqual(
      [],
    );
    await asSession(PREVIOUS, OLD_SESSION, async () => {
      expect((await db.query("select sesion_ad_autorizada() ok,my_owner_id() owner")).rows).toEqual(
        [{ ok: false, owner: null }],
      );
      expect((await db.query("select * from empleados")).rows).toEqual([]);
      expect((await db.query("select * from user_roles")).rows).toEqual([]);
      expect((await db.query("select * from auditoria")).rows).toEqual([]);
    });
    expect(
      (await db.query("select nombre,firma_path,activo from profiles where id=$1", [PREVIOUS]))
        .rows,
    ).toEqual([
      {
        nombre: "Administrador anterior",
        firma_path: `firmas-usuarios/${PREVIOUS}.png`,
        activo: false,
      },
    ]);
  });

  it("conserva actas firmadas, movimientos, archivos y todos los eventos anteriores sin reescribirlos", async () => {
    // La jerarquía nueva no altera documentos ni eventos del cambio anterior.
    expect(await dataSnapshot()).toEqual(historicalData);
    expect(
      (await db.query("select * from auditoria where id=any($1) order by id", [auditIds])).rows,
    ).toEqual(historicalAudit);
    await asAdmin(async () => {
      expect(
        (await db.query("select id,owner_id from auditoria where id=$1", [legacyEvent])).rows,
      ).toEqual([]);
      expect((await db.query("select * from auditoria where detalle='Evento ajeno'")).rows).toEqual(
        [],
      );
      expect(
        (
          await db.query("select tecnico_id,owner_id,tecnico_nombre from actas where id=$1", [
            signed,
          ])
        ).rows,
      ).toEqual([
        { tecnico_id: PREVIOUS, owner_id: PREVIOUS, tecnico_nombre: "Administrador anterior" },
      ]);
      expect((await db.query("select name from storage.objects")).rows).toEqual([
        { name: `${signed}/original.pdf` },
      ]);
    });
    await expect(
      db.query("update auditoria set detalle='alterado' where id=$1", [legacyEvent]),
    ).rejects.toThrow(/auditoría no puede modificarse/);
    await expect(
      db.query("update actas set tecnico_id=$1 where id=$2", [ADMIN, signed]),
    ).rejects.toThrow(/inmutable/);
  });

  it("prepara el correo con el actor nuevo y conserva la copia técnica del autor anterior", async () => {
    const snapshot = (
      await db.query<{ snapshot: unknown }>("select app_private.snapshot_acta($1) snapshot", [
        pending,
      ])
    ).rows[0]!.snapshot;
    await expect(prepare(PREVIOUS)).rejects.toThrow(/Sin autorización/);
    await expect(prepare(OTHER_AUX)).rejects.toThrow(/Sin autorización/);
    await expect(prepare(AUX)).rejects.toThrow(/Sin permiso/);
    const result = (await prepare(ADMIN)).rows[0]!.r;
    expect(result.nuevo).toBe(true);
    expect(result.envio.actor_id).toBe(ADMIN);
    expect(
      (await db.query("select snapshot from acta_correos where id=$1", [result.envio.id])).rows,
    ).toEqual([{ snapshot }]);
    expect(
      (
        await db.query(
          "select user_id,owner_id from auditoria where accion='SOLICITUD_CORREO' and registro_id=$1",
          [pending],
        )
      ).rows,
    ).toEqual([{ user_id: ADMIN, owner_id: PREVIOUS }]);
    expect(
      (await db.query("select created_by from tokens_firma where acta_id=$1", [pending])).rows,
    ).toEqual([{ created_by: ADMIN }]);
    expect(await dataSnapshot()).toEqual(historicalData);
    await withServiceRole(db, () =>
      expect(db.query("select reservar_firma($1,$2,null)", [pending, ADMIN])).rejects.toThrow(
        /correo corporativo/,
      ),
    );
  });

  it("resuelve auditoría sin actor por documento, ítem o snapshot y respeta el ecosistema del snapshot", async () => {
    const events = [
      {
        action: "SCOPE_DOCUMENTO",
        actor: null,
        table: "actas",
        record: signed,
        snapshot: null,
        owner: PREVIOUS,
      },
      {
        action: "SCOPE_ITEM",
        actor: null,
        table: "acta_items",
        record: randomUUID(),
        snapshot: { acta_id: pending },
        owner: PREVIOUS,
      },
      {
        action: "SCOPE_SNAPSHOT",
        actor: null,
        table: "usuarios",
        record: null,
        snapshot: { owner_id: PREVIOUS },
        owner: PREVIOUS,
      },
      {
        action: "SCOPE_AJENO",
        actor: ADMIN,
        table: "usuarios",
        record: null,
        snapshot: { owner_id: OTHER_OWNER },
        owner: OTHER_OWNER,
      },
    ];
    for (const event of events) {
      expect(
        (
          await db.query(
            "insert into auditoria(user_id,tabla,accion,registro_id,despues) values($1,$2,$3,$4,$5) returning owner_id",
            [event.actor, event.table, event.action, event.record, event.snapshot],
          )
        ).rows,
      ).toEqual([{ owner_id: event.owner }]);
    }
    await asAdmin(async () => {
      expect(
        (await db.query("select accion from auditoria where accion like 'SCOPE_%' order by accion"))
          .rows,
      ).toEqual([]); // Los eventos conservan owner, pero admin ya no puede consultarlos.
    });
  });

  it("permite gestionar catálogos propios y rechaza trasladarlos a otro ecosistema", async () => {
    await asAdmin(async () => {
      const catalog = await id(
        "insert into catalogo_items(tipo,nombre) values('marca','Nueva') returning id",
      );
      expect(
        (await db.query("select owner_id from catalogo_items where id=$1", [catalog])).rows,
      ).toEqual([{ owner_id: PREVIOUS }]);
      await db.query("update catalogo_items set nombre='Actualizada' where id=$1", [catalog]);
      await expect(
        db.query("update catalogo_items set owner_id=$1 where id=$2", [OTHER_OWNER, catalog]),
      ).rejects.toThrow(/row-level security/);
      await db.query("delete from catalogo_items where id=$1", [catalog]);
      expect((await db.query("select id from catalogo_items where id=$1", [catalog])).rows).toEqual(
        [],
      );
    });
    await withUser(db, AUX, () =>
      expect(
        db.query("insert into catalogo_items(tipo,nombre) values('marca','No permitida')"),
      ).rejects.toThrow(/row-level security/),
    );
  });

  it("falla cerrado si al administrador le falta el ecosistema explícito", async () => {
    await db.query("update user_roles set owner_id=null where user_id=$1", [ADMIN]);
    await asAdmin(async () => {
      expect((await db.query("select my_owner_id() owner")).rows).toEqual([{ owner: null }]);
      expect((await db.query("select * from empleados")).rows).toEqual([]);
      expect((await db.query("select * from auditoria")).rows).toEqual([]);
      expect(
        (await db.query("select puede_ver_evento_auditoria($1) ok", [legacyEvent])).rows,
      ).toEqual([{ ok: false }]);
    });
    await expect(permissions(ADMIN)).rejects.toThrow(/ecosistema configurado/);
    await expect(prepare(ADMIN)).rejects.toThrow(/Sin autorización/);
  });
});
