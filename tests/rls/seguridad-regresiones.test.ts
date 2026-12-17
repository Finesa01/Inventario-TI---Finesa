import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase, withServiceRole, withUser } from "../helpers/pglite";
import {
  asignarRol,
  concederPermiso,
  crearCatalogosBasicos,
  crearUsuario,
} from "../helpers/fixtures";

const ADMIN = "d1000000-0000-4000-8000-000000000001";
const AUX = "d1000000-0000-4000-8000-000000000002";
const EXTERNAL = "d2000000-0000-4000-8000-000000000001";
const OTHER_AUX = "d2000000-0000-4000-8000-000000000002";
const SESSION = "d3000000-0000-4000-8000-000000000001";
let db: PGlite;
let ownActa: string, otherActa: string, foreignActa: string, equipment: string, spare: string;
let typeId: string, provider: string;
const scalarId = async (sql: string, values: unknown[] = []) =>
  (await db.query<{ id: string }>(sql, values)).rows[0]!.id;

async function denied(fn: () => Promise<unknown>, pattern: RegExp) {
  await db.exec("savepoint denied_operation");
  try {
    await expect(fn()).rejects.toThrow(pattern);
  } finally {
    await db.exec("rollback to denied_operation");
  }
}

beforeAll(async () => {
  db = await createTestDatabase();
  for (const [id, name] of [
    [ADMIN, "Admin"],
    [AUX, "Auxiliar"],
    [OTHER_AUX, "Otro auxiliar"],
  ]) {
    await crearUsuario(db, id!, `${id}@example.test`, name!);
  }
  await asignarRol(db, ADMIN, "admin");
  await asignarRol(db, AUX, "auxiliar", ADMIN);
  await asignarRol(db, OTHER_AUX, "auxiliar", EXTERNAL);
  typeId = (await crearCatalogosBasicos(db, ADMIN)).tipoId;
  const employee = await scalarId(
    "insert into empleados(email,nombre,identificacion,owner_id) values('prueba@finesa.com.co','Prueba','D10001',$1) returning id",
    [ADMIN],
  );
  const foreignEmployee = await scalarId(
    "insert into empleados(email,nombre,identificacion,owner_id) values('otra@finesa.com.co','Otra','D20001',$1) returning id",
    [EXTERNAL],
  );
  equipment = await scalarId(
    "insert into equipos(tipo_id,serie,owner_id) values($1,'SAFE-1',$2) returning id",
    [typeId, ADMIN],
  );
  spare = await scalarId(
    "insert into equipos(tipo_id,serie,owner_id) values($1,'SAFE-2',$2) returning id",
    [typeId, ADMIN],
  );
  ownActa = await scalarId(
    "insert into actas(tipo,empleado_id,tecnico_id,owner_id) values('entrega',$1,$2,$3) returning id",
    [employee, AUX, ADMIN],
  );
  otherActa = await scalarId(
    "insert into actas(tipo,empleado_id,tecnico_id,owner_id) values('entrega',$1,$2,$2) returning id",
    [employee, ADMIN],
  );
  foreignActa = await scalarId(
    "insert into actas(tipo,empleado_id,tecnico_id,owner_id) values('entrega',$1,$2,$3) returning id",
    [foreignEmployee, OTHER_AUX, EXTERNAL],
  );
  await db.query("insert into acta_items(acta_id,equipo_id,direccion) values($1,$2,'entrega')", [
    ownActa,
    equipment,
  ]);
  await db.query(
    "insert into storage.objects(bucket_id,name) values('actas',$1),('actas',$2),('actas',$3)",
    [`${ownActa}/original.pdf`, `${otherActa}/original.pdf`, `${foreignActa}/original.pdf`],
  );
  provider = await scalarId(
    "insert into proveedores(nombre,owner_id) values('Proveedor prueba',$1) returning id",
    [ADMIN],
  );
});
beforeEach(async () => {
  await db.exec("begin");
});
afterEach(async () => {
  await db.exec("rollback; reset role; set request.jwt.claim.session_id=''");
});
afterAll(async () => {
  await db?.close();
});

describe("Permisos de actas y estadísticas aplicados a las API de datos", () => {
  it("un auxiliar sin permisos no ve actas, ítems ni PDF", async () => {
    await withUser(db, AUX, async () => {
      for (const table of ["actas", "acta_items", "storage.objects"]) {
        expect((await db.query(`select id from ${table}`)).rows).toHaveLength(0);
      }
    });
  });
  it("repositorio_ver permite solo documentos del ecosistema", async () => {
    await concederPermiso(db, AUX, "repositorio_ver");
    await withUser(db, AUX, async () => {
      expect((await db.query("select id from actas")).rows).toHaveLength(2);
      expect((await db.query("select id from acta_items")).rows).toHaveLength(1);
      expect((await db.query("select id from storage.objects")).rows).toHaveLength(2);
    });
  });
  it("el creador puede leer su acta con permiso vigente, sin abrir todo el repositorio", async () => {
    await concederPermiso(db, AUX, "actas_entrega");
    await withUser(db, AUX, async () => {
      expect((await db.query("select id from actas")).rows).toEqual([{ id: ownActa }]);
      expect((await db.query("select name from storage.objects")).rows).toEqual([
        { name: `${ownActa}/original.pdf` },
      ]);
    });
  });
  it("reportes permite metadatos firmados y no permite descargar el PDF original", async () => {
    await db.query("update actas set tecnico_firma_path=$2, pdf_path=$3 where id=$1", [
      ownActa,
      `${ownActa}/tecnico.png`,
      `${ownActa}/original.pdf`,
    ]);
    await db.query("update actas set estado='firmada', firmado_at=now() where id=$1", [ownActa]);
    await concederPermiso(db, AUX, "reportes_exportar");
    await withUser(db, AUX, async () => {
      expect((await db.query("select id from actas")).rows).toEqual([{ id: ownActa }]);
      expect((await db.query("select id from storage.objects")).rows).toHaveLength(0);
    });
  });
  it("conserva la descarga del empleado propietario sin abrir documentos de otro empleado", async () => {
    const employeeUser = "d4000000-0000-4000-8000-000000000001";
    await crearUsuario(db, employeeUser, "empleado@example.test", "Empleado");
    await asignarRol(db, employeeUser, "empleado");
    await db.query(
      "update empleados set user_id=$1 where id=(select empleado_id from actas where id=$2)",
      [employeeUser, ownActa],
    );
    await withUser(db, employeeUser, async () => {
      const documents = (
        await db.query<{ name: string }>("select name from storage.objects")
      ).rows.map((row) => row.name);
      expect(documents).toContain(`${ownActa}/original.pdf`);
      expect(documents).not.toContain(`${foreignActa}/original.pdf`);
    });
  });
  it("revocar el permiso bloquea añadir ítems aunque conserve repositorio_ver", async () => {
    await concederPermiso(db, AUX, "repositorio_ver");
    // La reserva anterior se conserva y no se genera una nueva línea.
    await withUser(db, AUX, async () => {
      await denied(
        () =>
          db.query("insert into acta_items(acta_id,equipo_id,direccion) values($1,$2,'entrega')", [
            ownActa,
            spare,
          ]),
        /row-level security/,
      );
      expect((await db.query("select id from acta_items")).rows).toHaveLength(1);
    });
  });
  it("las RPC de estadísticas exigen su permiso y no conceden acceso a PDF", async () => {
    await withUser(db, AUX, async () => {
      // Una transacción fallida se restaura con savepoint para probar cada límite.
      for (const name of ["estadisticas_inventario", "estadisticas_avanzadas"]) {
        await db.exec("savepoint denied_stats");
        await expect(db.query(`select ${name}()`)).rejects.toThrow(
          /Sin permiso para consultar estadísticas/,
        );
        await db.exec("rollback to denied_stats");
      }
    });
    await concederPermiso(db, AUX, "estadisticas_ver");
    await withUser(db, AUX, async () => {
      const stats = (
        await db.query<{ result: { total: number; actas_pendientes: number } }>(
          "select estadisticas_inventario() as result",
        )
      ).rows[0]!.result;
      expect(stats.total).toBe(2);
      expect(stats.actas_pendientes).toBe(2);
      const advanced = (
        await db.query<{ result: { pendientes: number } }>(
          "select estadisticas_avanzadas() as result",
        )
      ).rows[0]!.result;
      expect(advanced.pendientes).toBe(2);
      expect((await db.query("select id from actas")).rows).toHaveLength(0);
      expect((await db.query("select id from storage.objects")).rows).toHaveLength(0);
    });
    await concederPermiso(db, OTHER_AUX, "estadisticas_ver");
    await withUser(db, OTHER_AUX, async () => {
      const stats = (
        await db.query<{ result: { total: number; actas_pendientes: number } }>(
          "select estadisticas_inventario() as result",
        )
      ).rows[0]!.result;
      expect(stats.total).toBe(0);
      expect(stats.actas_pendientes).toBe(1);
    });
  });
});

describe("Trazabilidad y recepción solo mediante operaciones autorizadas", () => {
  it.each([
    "created_by='d1000000-0000-4000-8000-000000000001'",
    "created_at='2000-01-01'",
    "prestamo_hasta=current_date+1",
    "baja_documento_path='otra.pdf'",
    "reparacion_inicio=now()",
    "codigo_interno=true",
  ])("rechaza actualizar el campo reservado: %s", async (change) => {
    await concederPermiso(db, AUX, "equipos_editar");
    await withUser(db, AUX, async () => {
      await db.exec("set local app.estado_ok='1'; set local app.recibiendo_pedido='1'");
      await denied(
        () => db.query(`update equipos set ${change} where id=$1`, [equipment]),
        /campos de trazabilidad/,
      );
    });
  });
  it("permite editar información general y registra al actor real al crear", async () => {
    await concederPermiso(db, AUX, "equipos_editar");
    await withUser(db, AUX, async () => {
      await db.query("update equipos set modelo='Modelo autorizado' where id=$1", [equipment]);
      const inserted = await db.query<{ created_by: string; current_date: boolean }>(
        "insert into equipos(tipo_id,serie,owner_id,created_by,created_at) values($1,'SAFE-NEW',$2,$2,'2000-01-01') returning created_by,created_at>now()-interval '1 minute' as current_date",
        [typeId, ADMIN],
      );
      expect(inserted.rows[0]).toEqual({ created_by: AUX, current_date: true });
    });
  });
  it("las banderas de contexto no autorizan cambiar estado o serie directamente", async () => {
    await concederPermiso(db, AUX, "equipos_editar");
    await withUser(db, AUX, async () => {
      await db.exec("set local app.estado_ok='1'; set local app.serie_ok='1'");
      await denied(
        () => db.query("update equipos set estado='de_baja' where id=$1", [equipment]),
        /estado del equipo/,
      );
      await denied(
        () => db.query("update equipos set serie='CAMBIADA' where id=$1", [equipment]),
        /número de serie/,
      );
    });
  });
  it("bloquea cerrar un pedido sin recibir y permite recepción parcial y completa por RPC", async () => {
    await concederPermiso(db, AUX, "reabastecimiento_gestionar");
    await withUser(db, AUX, async () => {
      await denied(
        () =>
          db.query("insert into pedidos_compra(proveedor_id,numero,owner_id) values($1,999,$2)", [
            provider,
            ADMIN,
          ]),
        /permission denied/,
      );
      const pedido = await scalarId("select crear_pedido($1,$2::jsonb,null,null,'pedido') as id", [
        provider,
        JSON.stringify([{ tipo_id: typeId, cantidad: 2 }]),
      ]);
      const line = await scalarId("select id from pedido_lineas where pedido_id=$1", [pedido]);
      await db.exec("set local app.recibiendo_pedido='1'");
      await denied(
        () => db.query("delete from pedido_lineas where id=$1", [line]),
        /líneas de un borrador/,
      );
      await db.exec("set local app.recibiendo_pedido=''");
      await db.exec("savepoint invalid_close");
      await expect(
        db.query("update pedidos_compra set estado='recibido' where id=$1", [pedido]),
      ).rejects.toThrow(/recibir_pedido_linea/);
      await db.exec("rollback to invalid_close");
      await db.query(
        "select recibir_pedido_linea($1,array['SAFE-R1'],0,null,null,null,1,null,null)",
        [line],
      );
      expect(
        (await db.query("select estado from pedidos_compra where id=$1", [pedido])).rows,
      ).toEqual([{ estado: "parcial" }]);
      await db.query(
        "select recibir_pedido_linea($1,array['SAFE-R2'],0,null,null,null,1,null,null)",
        [line],
      );
      expect(
        (await db.query("select estado from pedidos_compra where id=$1", [pedido])).rows,
      ).toEqual([{ estado: "recibido" }]);
    });
  });
});

describe("Auditoría de aceptación sin identidad de personal", () => {
  it("el evento sin user_id conserva su ecosistema y el administrador no puede leer auditoría", async () => {
    await db.query(
      "insert into auditoria(user_id,tabla,accion,registro_id,detalle) values(null,'actas','FIRMA',$1,'Evento sintético'),(null,'actas','FIRMA',$2,'Evento externo')",
      [ownActa, foreignActa],
    );
    expect(
      (
        await db.query(
          "select registro_id,owner_id from auditoria where accion='FIRMA' order by id",
        )
      ).rows,
    ).toEqual([
      { registro_id: ownActa, owner_id: ADMIN },
      { registro_id: foreignActa, owner_id: EXTERNAL },
    ]);
    await withUser(db, ADMIN, async () => {
      expect(
        (
          await db.query(
            "select auth.uid() actor, is_active(auth.uid()) active, usuario_habilitado(auth.uid()) enabled, sesion_ad_autorizada() ad, my_owner_id() owner, has_role(auth.uid(),'admin') admin",
          )
        ).rows,
      ).toEqual([
        { actor: ADMIN, active: true, enabled: true, ad: true, owner: ADMIN, admin: true },
      ]);
      expect(
        (await db.query("select registro_id,owner_id from auditoria where accion='FIRMA'")).rows,
      ).toEqual([]);
    });
    await withUser(db, AUX, async () => {
      expect((await db.query("select id from auditoria")).rows).toHaveLength(0);
    });
  });
  it("resuelve eventos históricos sin actualizarlos y conserva su inmutabilidad", async () => {
    // Solo la base efímera: representa una fila creada antes de la nueva columna.
    await db.exec("alter table auditoria disable trigger auditoria_fijar_owner");
    await db.query(
      "insert into auditoria(tabla,accion,registro_id) values('actas','LEGACY_FIRMA',$1)",
      [ownActa],
    );
    await db.exec("alter table auditoria enable trigger auditoria_fijar_owner");
    await withUser(db, ADMIN, async () => {
      expect(
        (await db.query("select owner_id from auditoria where accion='LEGACY_FIRMA'")).rows,
      ).toEqual([]);
    });
    await denied(
      () => db.query("update auditoria set detalle='cambio' where accion='LEGACY_FIRMA'"),
      /no puede modificarse/,
    );
  });
});

describe("Vigencia absoluta de validación AD", () => {
  it("ocho horas vencidas bloquean REST, Storage, roles y RPC sin borrar datos", async () => {
    await db.query("update profiles set acceso_ad_obligatorio=true where id=$1", [AUX]);
    await db.query("insert into ad_identidades(usuario_ad,user_id) values('aux.seguridad',$1)", [
      AUX,
    ]);
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)", [SESSION, AUX]);
    await concederPermiso(db, AUX, "repositorio_ver");
    await concederPermiso(db, AUX, "estadisticas_ver");
    await withServiceRole(db, () =>
      db.query("select registrar_sesion_ad($1,$2,'aux.seguridad')", [SESSION, AUX]),
    );
    await db.query("select set_config('request.jwt.claim.session_id',$1,true)", [SESSION]);
    await withUser(db, AUX, async () => {
      expect((await db.query("select sesion_ad_autorizada() as ok")).rows).toEqual([{ ok: true }]);
      expect((await db.query("select id from actas")).rows).toHaveLength(2);
    });
    await db.query(
      "update ad_sesiones set created_at=now()-interval '8 hours' where session_id=$1",
      [SESSION],
    );
    await withUser(db, AUX, async () => {
      expect((await db.query("select sesion_ad_autorizada() as ok")).rows).toEqual([{ ok: false }]);
      for (const table of ["profiles", "user_roles", "actas", "equipos", "storage.objects"]) {
        expect((await db.query(`select * from ${table}`)).rows).toHaveLength(0);
      }
      await db.exec("savepoint expired_rpc");
      await expect(db.query("select estadisticas_inventario()")).rejects.toThrow(/Sin permiso/);
      await db.exec("rollback to expired_rpc");
    });
    await db.exec("savepoint no_renewal");
    await expect(
      withServiceRole(db, () =>
        db.query("select registrar_sesion_ad($1,$2,'aux.seguridad')", [SESSION, AUX]),
      ),
    ).rejects.toThrow();
    await db.exec("rollback to no_renewal; reset role");
    expect(
      (
        await db.query(
          "select created_at=now()-interval '8 hours' as original from ad_sesiones where session_id=$1",
          [SESSION],
        )
      ).rows,
    ).toEqual([{ original: true }]);
  });
});
