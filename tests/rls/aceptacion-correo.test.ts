import { createHash, randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase, withServiceRole, withUser } from "../helpers/pglite";
import { asignarRol, crearCatalogosBasicos, crearUsuario } from "../helpers/fixtures";
import { prepararCorreoPrueba } from "../helpers/correo";
const ADMIN = "91000000-0000-4000-8000-000000000001";
const OTHER = "91000000-0000-4000-8000-000000000002";
describe("actas aceptadas por correo", () => {
  let db: PGlite, empleado: string, equipo: string;
  const id = async (sql: string, args: unknown[] = []) =>
    (await db.query<{ id: string }>(sql, args)).rows[0]!.id;
  const payload = () => ({
    modo: "acta",
    empleado,
    tipo: "entrega",
    items: [{ equipo_id: equipo }],
  });
  const crear = (solicitud = randomUUID()) =>
    withUser(db, ADMIN, () => id("select crear_acta_solicitud($1,$2) id", [solicitud, payload()]));
  const lista = async () => {
    const acta = await crear();
    await db.query("update actas set tecnico_firma_path='tecnico.png' where id=$1", [acta]);
    const token = await prepararCorreoPrueba(db, acta, ADMIN);
    return { acta, token };
  };
  const consultar = (token: string) =>
    withServiceRole(db, () =>
      db.query<{ r: { aceptada: boolean; envio: { estado: string } } }>(
        "select consultar_aceptacion($1) r",
        [token],
      ),
    );
  const prepararSinEnviar = async () => {
    const acta = await crear();
    const solicitud = randomUUID();
    const token = createHash("sha256").update(solicitud).digest("hex");
    await db.query("update actas set tecnico_firma_path='tecnico.png' where id=$1", [acta]);
    await withServiceRole(db, () =>
      db.query("select preparar_correo_acta($1,$2,$3,$4)", [acta, ADMIN, solicitud, token]),
    );
    return { acta, solicitud };
  };
  const recuperar = (acta: string) =>
    withServiceRole(
      db,
      async () =>
        (
          await db.query<{ total: number }>("select recuperar_envio_acta_interrumpido($1) total", [
            acta,
          ])
        ).rows[0]!.total,
    );
  beforeEach(async () => {
    db = await createTestDatabase();
    await crearUsuario(db, ADMIN, "admin@finesa.com.co", "Admin");
    await asignarRol(db, ADMIN, "admin");
    const cat = await crearCatalogosBasicos(db, ADMIN);
    empleado = await id(
      "insert into empleados(nombre,identificacion,email,owner_id) values('Ana','9191','ana@finesa.com.co',$1) returning id",
      [ADMIN],
    );
    equipo = await id(
      "insert into equipos(tipo_id,serie,owner_id) values($1,'EMAIL-1',$2) returning id",
      [cat.tipoId, ADMIN],
    );
  });
  afterEach(async () => {
    await db.close();
  });
  it.each([
    null,
    "",
    "ana@gmail.com",
    "ana@sub.finesa.com.co",
    "ana@finesa.com.co.evil",
    "a..b@finesa.com.co",
  ])("bloquea correo %s sin acta parcial", async (email) => {
    await db.query("update empleados set email=$1 where id=$2", [email, empleado]);
    await expect(crear()).rejects.toThrow(/correo corporativo/);
    expect((await db.query("select * from actas")).rows).toHaveLength(0);
  });
  it("la misma solicitud crea una sola acta y rechaza otro contenido", async () => {
    const key = randomUUID(),
      acta = await crear(key);
    expect(await crear(key)).toBe(acta);
    await withUser(db, ADMIN, () =>
      expect(
        id("select crear_acta_solicitud($1,$2) id", [key, { ...payload(), observaciones: "otro" }]),
      ).rejects.toThrow(/otros datos/),
    );
    expect((await db.query("select * from actas")).rows).toHaveLength(1);
  });
  it("vigencia de 72 horas y lectura sin firma", async () => {
    const { acta, token } = await lista();
    expect((await consultar(token)).rows[0]!.r.aceptada).toBe(false);
    const row = (
      await db.query<{ estado: string; horas: number }>(
        "select a.estado,extract(epoch from(c.expires_at-c.created_at))/3600 horas from actas a join acta_correos c on a.id=c.acta_id where a.id=$1",
        [acta],
      )
    ).rows[0]!;
    expect(row.estado).toBe("pendiente");
    expect(Number(row.horas)).toBeCloseTo(72, 1);
    await db.query("update acta_correos set expires_at=now()-interval '1 second'");
    await expect(consultar(token)).rejects.toThrow(/venció/);
  });
  it("almacena solo SHA-256 y un hash robado no sirve como enlace", async () => {
    const { acta, token } = await lista();
    const hash = createHash("sha256").update(token).digest("hex");
    const stored = (
      await db.query<{ token_hash: string }>(
        "select token_hash from tokens_firma where acta_id=$1",
        [acta],
      )
    ).rows[0]!;
    expect(stored.token_hash).toBe(hash);
    expect(stored.token_hash).not.toBe(token);
    expect((await consultar(token)).rows[0]!.r.aceptada).toBe(false);
    await expect(consultar(hash)).rejects.toThrow(/inválido/);
  });
  it("rechaza firmas anteriores y acceso directo a solicitudes", async () => {
    const { acta, token } = await lista();
    await withUser(db, ADMIN, async () => {
      await expect(db.query("select * from acta_correos")).rejects.toThrow(/permission denied/);
      await expect(db.query("select consultar_aceptacion($1)", [token])).rejects.toThrow(
        /permission denied/,
      );
    });
    await withServiceRole(db, () =>
      expect(db.query("select reservar_firma($1,$2,null)", [acta, ADMIN])).rejects.toThrow(
        /correo corporativo/,
      ),
    );
    await crearUsuario(db, OTHER, "otro@finesa.com.co", "Otro");
    await asignarRol(db, OTHER, "auxiliar", OTHER);
    await withServiceRole(db, () =>
      expect(
        db.query("select preparar_correo_acta($1,$2,$3,$4)", [
          acta,
          OTHER,
          randomUUID(),
          "a".repeat(64),
        ]),
      ).rejects.toThrow(/autorización/),
    );
  });
  it("reenviar revoca el token previo incluso si cambia otra vez el correo", async () => {
    const { acta, token } = await lista();
    const nuevo = await prepararCorreoPrueba(db, acta, ADMIN);
    await expect(consultar(token)).rejects.toThrow(/revocado/);
    await db.query("update empleados set email='otra@finesa.com.co' where id=$1", [empleado]);
    await db.query("update empleados set email='ana@finesa.com.co' where id=$1", [empleado]);
    await expect(consultar(nuevo)).rejects.toThrow(/revocado/);
  });
  it("cambios de documento o anulación invalidan el enlace", async () => {
    const { acta, token } = await lista();
    await db.query("update actas set observaciones='cambio' where id=$1", [acta]);
    await expect(consultar(token)).rejects.toThrow(/revocado/);
    const nuevo = await prepararCorreoPrueba(db, acta, ADMIN);
    await withUser(db, ADMIN, () => db.query("select anular_acta($1,'error')", [acta]));
    await expect(consultar(nuevo)).rejects.toThrow(/revocado/);
  });
  it("serializa envíos, conserva el mismo request y permite recuperar un envío interrumpido", async () => {
    const acta = await crear();
    await db.query("update actas set tecnico_firma_path='tecnico.png' where id=$1", [acta]);
    const key = randomUUID();
    await withServiceRole(db, async () => {
      const prep = () =>
        db.query<{ r: { nuevo: boolean } }>("select preparar_correo_acta($1,$2,$3,$4) r", [
          acta,
          ADMIN,
          key,
          "d".repeat(64),
        ]);
      expect((await prep()).rows[0]!.r.nuevo).toBe(true);
      expect((await prep()).rows[0]!.r.nuevo).toBe(false);
      await expect(
        db.query("select preparar_correo_acta($1,$2,$3,$4)", [
          acta,
          ADMIN,
          randomUUID(),
          "e".repeat(64),
        ]),
      ).rejects.toThrow(/Envío en proceso/);
      await db.query("update acta_correos set created_at=now()-interval '4 minutes'");
      await db.query("select preparar_correo_acta($1,$2,$3,$4)", [
        acta,
        ADMIN,
        randomUUID(),
        "e".repeat(64),
      ]);
    });
    expect(
      (await db.query("select id from acta_correos where estado='revocado'")).rows,
    ).toHaveLength(1);
  });

  it("registra fases y hora del progreso sin añadir eventos por cada fase", async () => {
    const { solicitud } = await prepararSinEnviar();
    const fases = [
      "preparando_pdf",
      "conectando",
      "negociando_tls",
      "autenticando",
      "remitente",
      "destinatario",
      "transfiriendo",
      "confirmando",
      "reintentando",
    ];
    const before = (
      await db.query<{ hora: Date; fase: string | null; codigo: string | null }>(
        "select actualizado_at hora,fase,codigo_error codigo from acta_correos where id=$1",
        [solicitud],
      )
    ).rows[0]!;
    expect(before.fase).toBeNull();
    expect(before.codigo).toBeNull();
    expect(before.hora).toBeTruthy();
    const events = (await db.query("select id from auditoria where accion='CORREO'")).rows.length;
    await withServiceRole(db, async () => {
      for (const fase of fases) {
        const row = (
          await db.query<{ fase: string; actualizada: boolean }>(
            "update acta_correos set fase=$2,actualizado_at='2000-01-01' where id=$1 returning fase,actualizado_at>$3::timestamptz actualizada",
            [solicitud, fase, before.hora],
          )
        ).rows[0]!;
        expect(row).toEqual({ fase, actualizada: true });
      }
      await expect(
        db.query("update acta_correos set fase='desconocida' where id=$1", [solicitud]),
      ).rejects.toThrow(/acta_correos_fase_valida/);
      await expect(
        db.query("update acta_correos set codigo_error='detalle del servidor' where id=$1", [
          solicitud,
        ]),
      ).rejects.toThrow(/acta_correos_codigo_error_seguro/);
      await db.query("update acta_correos set codigo_error='SMTP_TIMEOUT' where id=$1", [
        solicitud,
      ]);
    });
    expect((await db.query("select id from auditoria where accion='CORREO'")).rows).toHaveLength(
      events,
    );
  });

  it("recupera fases interrumpidas con estado conservador, auditoría y tokens intactos", async () => {
    const { acta, solicitud } = await prepararSinEnviar();
    const tokenAntes = (await db.query("select * from tokens_firma where acta_id=$1", [acta])).rows;
    const actaAntes = (await db.query("select * from actas where id=$1", [acta])).rows;
    const escenarios = [
      ["preparando", null, "error"],
      ["preparando", "preparando_pdf", "error"],
      ["enviando", "conectando", "incierto"],
      ["enviando", "negociando_tls", "incierto"],
      ["enviando", "autenticando", "incierto"],
      ["enviando", "remitente", "incierto"],
      ["enviando", "destinatario", "incierto"],
      ["enviando", "reintentando", "incierto"],
      ["enviando", "transfiriendo", "incierto"],
      ["enviando", "confirmando", "incierto"],
      ["enviando", null, "incierto"],
    ];
    for (const [estado, fase, esperado] of escenarios) {
      await withServiceRole(db, () =>
        db.query(
          "update acta_correos set estado=$2,fase=$3,created_at=clock_timestamp()-interval '4 minutes',codigo_error=null,error=null where id=$1",
          [solicitud, estado, fase],
        ),
      );
      const eventosAntes = (await db.query("select id from auditoria where accion='CORREO'")).rows
        .length;
      expect(await recuperar(acta)).toBe(1);
      expect(await recuperar(acta)).toBe(0);
      const row = (
        await db.query<{
          estado: string;
          codigo_error: string;
          error: string;
          fase: string | null;
        }>("select estado,codigo_error,error,fase from acta_correos where id=$1", [solicitud])
      ).rows[0]!;
      expect(row.estado).toBe(esperado);
      expect(row.fase).toBe(fase);
      expect(row.codigo_error).toBe(
        esperado === "incierto" ? "ENVIO_INCIERTO" : "ENVIO_INTERRUMPIDO",
      );
      expect(row.error).toContain(
        esperado === "incierto" ? "podría haber sido recibido" : "antes de transferir",
      );
      expect((await db.query("select id from auditoria where accion='CORREO'")).rows).toHaveLength(
        eventosAntes + 1,
      );
    }
    expect((await db.query("select * from tokens_firma where acta_id=$1", [acta])).rows).toEqual(
      tokenAntes,
    );
    expect((await db.query("select * from actas where id=$1", [acta])).rows).toEqual(actaAntes);
  });

  it("conserva el bloqueo de tres minutos y no altera envíos recientes o finalizados", async () => {
    const { acta, solicitud } = await prepararSinEnviar();
    expect(await recuperar(acta)).toBe(0);
    await withServiceRole(db, () =>
      expect(
        db.query("select preparar_correo_acta($1,$2,$3,$4)", [
          acta,
          ADMIN,
          randomUUID(),
          "f".repeat(64),
        ]),
      ).rejects.toThrow(/Envío en proceso/),
    );
    for (const estado of ["enviado", "error", "incierto", "revocado"]) {
      await db.query(
        "update acta_correos set estado=$2,created_at=clock_timestamp()-interval '4 minutes' where id=$1",
        [solicitud, estado],
      );
      const antes = (await db.query("select * from acta_correos where id=$1", [solicitud])).rows;
      expect(await recuperar(acta)).toBe(0);
      expect((await db.query("select * from acta_correos where id=$1", [solicitud])).rows).toEqual(
        antes,
      );
    }
    await db.query(
      "update acta_correos set estado='enviando',invalidado_at=clock_timestamp() where id=$1",
      [solicitud],
    );
    expect(await recuperar(acta)).toBe(0);
    await db.query(
      "update acta_correos set estado='aceptado',invalidado_at=null,aceptado_at=clock_timestamp() where id=$1",
      [solicitud],
    );
    const aceptado = (await db.query("select * from acta_correos where id=$1", [solicitud])).rows;
    expect(await recuperar(acta)).toBe(0);
    await withServiceRole(db, () =>
      expect(
        db.query("update acta_correos set fase='confirmando' where id=$1", [solicitud]),
      ).rejects.toThrow(/aceptación es inmutable/),
    );
    expect((await db.query("select * from acta_correos where id=$1", [solicitud])).rows).toEqual(
      aceptado,
    );
  });

  it("reserva recuperación al servidor y mantiene el aislamiento entre actas", async () => {
    const { acta, solicitud } = await prepararSinEnviar();
    await db.query(
      "update acta_correos set created_at=clock_timestamp()-interval '4 minutes' where id=$1",
      [solicitud],
    );
    await withUser(db, ADMIN, () =>
      expect(db.query("select recuperar_envio_acta_interrumpido($1)", [acta])).rejects.toThrow(
        /permission denied/,
      ),
    );
    await expect(db.query("select recuperar_envio_acta_interrumpido($1)", [acta])).rejects.toThrow(
      /exclusiva del servidor/,
    );
    expect(await recuperar(randomUUID())).toBe(0);
    expect(
      (
        await db.query<{ estado: string }>("select estado from acta_correos where id=$1", [
          solicitud,
        ])
      ).rows[0]!.estado,
    ).toBe("preparando");
    expect(await recuperar(acta)).toBe(1);
  });
});
