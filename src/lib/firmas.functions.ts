import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { actaDTO, clientIp, ejecutarFirma, type ActaCompleta } from "./firmas.server";
import { checkRateLimit } from "./security.server";
import { enviarActaServidor, consultarAceptacion } from "./acta-correo.server";
import { copiarFirmaTecnico } from "./firma-tecnico.server";
import { limitArray } from "./input-limits";

const tokenSchema = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) });
const envioSchema = z.object({ actaId: z.string().uuid(), solicitudId: z.string().uuid() });
const payloadSchema = z.discriminatedUnion("modo", [
  z.object({
    modo: z.literal("acta"),
    empleado: z.string().uuid(),
    tipo: z.enum(["entrega", "devolucion", "cambio"]),
    observaciones: z.string().max(10000).nullable(),
    items: z
      .array(
        z.object({
          equipo_id: z.string().uuid(),
          direccion: z.enum(["entrega", "devolucion"]),
          estado_destino: z.string(),
          estado_fisico: z.string(),
          accesorios: z.string().nullable(),
          nota: z.string().nullable(),
        }),
      )
      .min(1)
      .max(1000),
  }),
  z.object({
    modo: z.literal("contingencia"),
    equipo: z.string().uuid(),
    contingencia: z.string().uuid(),
    motivo: z.string().min(1).max(10000),
    hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    proveedor: z.string().uuid().nullable(),
  }),
]);

export const crearYEnviarActa = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => {
    if (d && typeof d === "object" && "payload" in d) {
      const payload = d.payload;
      if (payload && typeof payload === "object" && "items" in payload)
        limitArray(payload.items, 1000, "Equipos del acta");
    }
    return z.object({ solicitudId: z.string().uuid(), payload: payloadSchema }).parse(d);
  })
  .handler(async ({ data, context }) => {
    const result = await context.supabase.rpc("crear_acta_solicitud", {
      p_solicitud: data.solicitudId,
      p_payload: data.payload,
    });
    if (result.error || !result.data)
      throw new Error(result.error?.message || "No se confirmó la creación del acta.");
    const actaId = result.data;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const a = await context.supabase
        .from("actas")
        .select("id,estado,tecnico_id,tecnico_firma_path")
        .eq("id", actaId)
        .single();
      if (a.error || !a.data || a.data.tecnico_id !== context.userId)
        throw new Error("No se pudo comprobar el acta creada.");
      if (a.data.estado !== "pendiente")
        return {
          actaId,
          enviado: true,
          enProceso: false,
          solicitudId: data.solicitudId,
          error: null,
        };
      const copia = await copiarFirmaTecnico(supabaseAdmin, a.data, context.userId);
      if (!copia.ok)
        throw new Error("No se pudo asociar la firma del técnico. Reintente desde el detalle.");
      return {
        actaId,
        ...(await enviarActaServidor(supabaseAdmin, actaId, context.userId, data.solicitudId)),
      };
    } catch (error) {
      return {
        actaId,
        enviado: false,
        enProceso: false,
        solicitudId: data.solicitudId,
        error:
          error instanceof Error
            ? error.message
            : "Acta creada. Reintente el envío desde su detalle.",
      };
    }
  });

export const reenviarActa = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => envioSchema.parse(d))
  .handler(async ({ data, context }) => {
    const permiso = await context.supabase.rpc("has_permiso", {
      _user_id: context.userId,
      _p: "firmas_capturar",
    });
    const a = await context.supabase
      .from("actas")
      .select("id,estado")
      .eq("id", data.actaId)
      .maybeSingle();
    if (permiso.error || !permiso.data || !a.data || a.data.estado !== "pendiente")
      throw new Error("No tiene permiso para enviar esta acta pendiente.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return enviarActaServidor(supabaseAdmin, data.actaId, context.userId, data.solicitudId);
  });

export const estadoCorreoActa = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ actaId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const a = await context.supabase.from("actas").select("id").eq("id", data.actaId).maybeSingle();
    if (a.error || !a.data) throw new Error("Acta no disponible.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const recuperacion = await supabaseAdmin.rpc("recuperar_envio_acta_interrumpido", {
      p_acta: data.actaId,
    });
    if (recuperacion.error)
      throw new Error("No se pudo comprobar el estado del envío. Intente nuevamente.");
    const result = await supabaseAdmin
      .from("acta_correos")
      .select(
        "id,destinatario,estado,fase,actualizado_at,codigo_error,intentos,created_at,expires_at,enviado_at,aceptado_at,error",
      )
      .eq("acta_id", data.actaId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (result.error) throw new Error("No se pudo consultar el envío.");
    return result.data;
  });

export const obtenerActaPorToken = createServerFn({ method: "POST" })
  .inputValidator((d) => tokenSchema.parse(d))
  .handler(async ({ data }) => {
    if (!checkRateLimit("ver-token:" + clientIp(), 25, 5 * 60000).allowed)
      throw new Error("Demasiadas solicitudes. Espere unos minutos.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    try {
      const result = await consultarAceptacion(supabaseAdmin, data.token);
      if (result.aceptada)
        return { error: null, acta: null, aceptada: true, expires: null, pdf: null };
      const envio = result.envio!;
      const pdf = await supabaseAdmin.storage.from("actas").download(envio.pdf_path!);
      if (pdf.error || !pdf.data)
        throw new Error("No se pudo cargar el documento. Intente nuevamente.");
      return {
        error: null,
        acta: actaDTO(envio.snapshot as unknown as ActaCompleta),
        aceptada: false,
        expires: envio.expires_at,
        pdf: Buffer.from(await pdf.data.arrayBuffer()).toString("base64"),
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : "Enlace no disponible",
        acta: null,
        aceptada: false,
        expires: null,
        pdf: null,
      };
    }
  });

export const firmarConToken = createServerFn({ method: "POST" })
  .inputValidator((d) => tokenSchema.extend({ acepto: z.literal(true) }).parse(d))
  .handler(async ({ data }) => {
    if (!checkRateLimit("aceptar-token:" + clientIp(), 10, 5 * 60000).allowed)
      throw new Error("Demasiados intentos. Espere unos minutos.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const result = await consultarAceptacion(supabaseAdmin, data.token);
    if (result.aceptada) return { ok: true, ya_firmada: true };
    const envio = result.envio!;
    return ejecutarFirma(supabaseAdmin, {
      actaId: envio.acta_id,
      medio: "aceptación por correo corporativo",
      actorId: null,
      tokenFirma: data.token,
      correo: envio.destinatario,
      documentoHash: envio.pdf_hash!,
    });
  });

export const urlArchivo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ actaId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    // RLS confirma que el usuario puede ver el acta (personal o el propio empleado)
    const { data: acta } = await context.supabase
      .from("actas")
      .select("id, pdf_path")
      .eq("id", data.actaId)
      .maybeSingle();
    if (!acta?.pdf_path) throw new Error("El acta no tiene PDF disponible.");
    // Storage vuelve a autorizar la descarga: leer metadatos para reportes no
    // concede acceso al documento original ni permite firmar una URL con admin.
    const { data: s, error } = await context.supabase.storage
      .from("actas")
      .createSignedUrl(acta.pdf_path, 300);
    if (error) throw new Error(error.message);
    const { browserStorageUrl } = await import("./browser-backend.server");
    return { url: browserStorageUrl(s.signedUrl) };
  });
