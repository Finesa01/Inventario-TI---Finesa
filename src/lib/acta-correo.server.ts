import { createHash, randomBytes } from "node:crypto";
import { setTimeout as esperar } from "node:timers/promises";
import type { Database } from "@/integrations/supabase/types";
import { actaDTO, generarPdf, type ActaCompleta } from "./firmas.server";
import {
  clasificarErrorCorreo,
  mensajeActa,
  enviarCorreoConLimite,
  type FaseCorreo,
} from "./correo.server";
import { signatureOrigin } from "./signature-origin.server";

type Admin = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
export type EnvioActa = Database["public"]["Tables"]["acta_correos"]["Row"];
const trabajos = new Set<Promise<void>>();
const PLAZO_PROCESO_MS = 120_000;
const MAX_INTENTOS = 3;

/** Se usa para esperar trabajos ya registrados al verificar el ciclo de vida del servidor. */
export async function esperarEnviosActa() {
  await Promise.all([...trabajos]);
}

function conSenal<T>(pending: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () =>
      reject(
        new Error(
          "El proceso de envío excedió el tiempo máximo. Reintente desde el detalle del acta.",
        ),
      );
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(pending)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Persiste primero la solicitud; el documento y SMTP se procesan sin retener la petición HTTP. */
export async function enviarActaServidor(
  admin: Admin,
  actaId: string,
  actor: string,
  solicitud: string,
) {
  const origin = signatureOrigin();
  if (!origin)
    throw new Error("Configure la dirección de aceptación accesible desde las redes autorizadas.");
  const token = randomBytes(32).toString("hex");
  const preparado = await admin.rpc("preparar_correo_acta", {
    p_acta: actaId,
    p_actor: actor,
    p_solicitud: solicitud,
    p_token: token,
  });
  if (preparado.error) throw new Error(preparado.error.message);
  const { nuevo, envio } = preparado.data as unknown as { nuevo: boolean; envio: EnvioActa };
  if (!nuevo)
    return {
      enviado: envio.estado === "enviado" || envio.estado === "aceptado",
      enProceso: ["preparando", "enviando"].includes(envio.estado),
      solicitudId: envio.id,
      solicitudCreadaAt: envio.created_at,
      error: envio.error,
      destinatario: envio.destinatario,
    };

  // No se persiste el token original. Tras un reinicio se recupera el estado y se requiere un reenvío explícito.
  const trabajo = new Promise<void>((resolve) => setImmediate(resolve))
    .then(() => procesarEnvio(admin, envio, token, origin))
    .catch(() => {
      console.error("No se pudo completar el registro del envío de acta; consulte su estado.");
    })
    .finally(() => trabajos.delete(trabajo));
  trabajos.add(trabajo);
  return {
    enviado: false,
    enProceso: true,
    solicitudId: envio.id,
    solicitudCreadaAt: envio.created_at,
    error: null,
    destinatario: envio.destinatario,
  };
}

async function procesarEnvio(admin: Admin, envio: EnvioActa, token: string, origin: string) {
  const controller = new AbortController();
  const creado = Date.parse(envio.created_at);
  const fin =
    Math.min(Date.now(), Number.isFinite(creado) ? creado : Date.now()) + PLAZO_PROCESO_MS;
  const exigirTiempo = () => {
    if (Date.now() >= fin) controller.abort();
    controller.signal.throwIfAborted();
  };
  const deadline = setTimeout(() => controller.abort(), Math.max(0, fin - Date.now()));
  let fase: FaseCorreo | "preparando_pdf" | "reintentando" = "preparando_pdf";
  let enviadoSMTP = false;
  let progresos = Promise.resolve();
  const actualizar = async (
    values: Database["public"]["Tables"]["acta_correos"]["Update"],
    final = false,
  ) => {
    if (!final) exigirTiempo();
    const signal = final
      ? AbortSignal.timeout(5000)
      : AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const result = await admin
      .from("acta_correos")
      .update(values)
      .eq("id", envio.id)
      .is("invalidado_at", null)
      .in("estado", ["preparando", "enviando"])
      .select("id")
      .abortSignal(signal)
      .maybeSingle();
    if (result.error || !result.data)
      throw new Error("No se confirmó el estado del envío. Revise el detalle antes de reenviar.");
  };
  const progreso = (next: FaseCorreo) => {
    fase = next;
    if (controller.signal.aborted) return;
    progresos = progresos.then(() => actualizar({ fase: next }));
    // Si no se puede conservar el progreso, detener el intento en vez de continuar sin trazabilidad.
    void progresos.catch(() => controller.abort());
  };
  try {
    await actualizar({ fase, error: null, codigo_error: null });
    const snapshot = envio.snapshot as unknown as ActaCompleta;
    const dto = actaDTO(snapshot);
    const storage = admin.storage.from("actas");
    const tecnico = await conSenal(
      storage.download(snapshot.acta.tecnico_firma_path!),
      controller.signal,
    );
    if (tecnico.error || !tecnico.data) throw new Error("No se pudo leer la firma del técnico.");
    const pdf = await conSenal(
      generarPdf(
        dto,
        null,
        {
          fecha: envio.created_at,
          ip: "Pendiente",
          medio: "Pendiente de aceptación por correo",
          ua: "Pendiente",
          pendiente: true,
          correo: envio.destinatario,
        },
        new Uint8Array(await tecnico.data.arrayBuffer()),
      ),
      controller.signal,
    );
    exigirTiempo();
    const path = `${envio.acta_id}/correos/${envio.id}/pendiente.pdf`;
    const upload = await conSenal(
      storage.upload(path, pdf, { contentType: "application/pdf", upsert: false }),
      controller.signal,
    );
    if (upload.error) throw new Error("No se pudo guardar el documento para enviar.");
    await actualizar({ pdf_path: path, pdf_hash: createHash("sha256").update(pdf).digest("hex") });
    const mensaje = mensajeActa({
      numero: dto.numero,
      tipo: dto.tipo,
      nombre: dto.empleado.nombre,
      destinatario: envio.destinatario,
      url: `${origin}/firmar/${token}`,
      expires: envio.expires_at,
      pdf,
      solicitud: envio.id,
    });
    for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
      fase = "conectando";
      await actualizar({
        estado: "enviando",
        intentos: intento,
        fase,
        codigo_error: null,
        error: null,
      });
      try {
        exigirTiempo();
        const result = await enviarCorreoConLimite(mensaje, {
          signal: controller.signal,
          onProgress: progreso,
        });
        if (!result.accepted?.length)
          throw Object.assign(new Error("El servidor no aceptó el destinatario."), {
            code: "EENVELOPE",
            fase: "destinatario",
          });
        enviadoSMTP = true;
        await progresos;
        await actualizar(
          {
            estado: "enviado",
            fase: "confirmando",
            enviado_at: new Date().toISOString(),
            message_id: result.messageId,
            error: null,
            codigo_error: null,
          },
          true,
        );
        return;
      } catch (error) {
        await progresos.catch(() => undefined);
        if (enviadoSMTP) throw error;
        const failure = clasificarErrorCorreo(error);
        if (!failure.transitorio || intento === MAX_INTENTOS || controller.signal.aborted) {
          await actualizar(
            {
              estado: failure.incierto ? "incierto" : "error",
              error: failure.mensaje,
              codigo_error: failure.codigo,
              fase: failure.fase ?? fase,
            },
            true,
          );
          return;
        }
        fase = "reintentando";
        await actualizar({ fase, codigo_error: failure.codigo });
        await esperar(1500, undefined, { signal: controller.signal });
      }
    }
  } catch (error) {
    const incierto = enviadoSMTP || ["transfiriendo", "confirmando"].includes(fase);
    await progresos.catch(() => undefined);
    await actualizar(
      {
        estado: incierto ? "incierto" : "error",
        fase,
        codigo_error: incierto
          ? "ENVIO_INCIERTO"
          : controller.signal.aborted
            ? "PLAZO_PROCESO"
            : "PREPARACION_ERROR",
        error: incierto
          ? "El correo podría haberse enviado, pero no se confirmó el resultado. Revise antes de reenviar."
          : controller.signal.aborted
            ? "El proceso de envío excedió el tiempo máximo. El acta está guardada; reintente desde su detalle."
            : error instanceof Error
              ? error.message
              : "No se pudo preparar el correo.",
      },
      true,
    ).catch(() => undefined);
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
}

export async function consultarAceptacion(admin: Admin, token: string) {
  const { data, error } = await admin.rpc("consultar_aceptacion", { p_token: token });
  if (error) throw new Error(error.message);
  return data as unknown as {
    aceptada: boolean;
    numero?: number;
    acta_id?: string;
    envio?: EnvioActa;
  };
}
