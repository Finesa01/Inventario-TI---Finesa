import { createHash, randomBytes } from "node:crypto";
import type { Database } from "@/integrations/supabase/types";
import { actaDTO, generarPdf, type ActaCompleta } from "./firmas.server";
import { clasificarErrorCorreo, mensajeActa, transporteCorreo } from "./correo.server";
import { signatureOrigin } from "./signature-origin.server";

type Admin = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
export type EnvioActa = Database["public"]["Tables"]["acta_correos"]["Row"];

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
      error: envio.error,
      destinatario: envio.destinatario,
    };
  const actualizar = async (values: Database["public"]["Tables"]["acta_correos"]["Update"]) => {
    const result = await admin
      .from("acta_correos")
      .update(values)
      .eq("id", envio.id)
      .is("invalidado_at", null)
      .in("estado", ["preparando", "enviando"])
      .select("id")
      .maybeSingle();
    if (result.error || !result.data)
      throw new Error("No se confirmó el estado del envío. Revise el detalle antes de reenviar.");
  };
  let enviadoSMTP = false;
  let duranteSMTP = false;
  try {
    const transport = transporteCorreo();
    const snapshot = envio.snapshot as unknown as ActaCompleta;
    const dto = actaDTO(snapshot);
    const storage = admin.storage.from("actas");
    const tecnico = await storage.download(snapshot.acta.tecnico_firma_path!);
    if (tecnico.error || !tecnico.data) throw new Error("No se pudo leer la firma del técnico.");
    const pdf = await generarPdf(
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
    );
    const path = `${actaId}/correos/${envio.id}/pendiente.pdf`;
    const upload = await storage.upload(path, pdf, {
      contentType: "application/pdf",
      upsert: false,
    });
    if (upload.error) throw new Error("No se pudo guardar el documento para enviar.");
    await actualizar({ pdf_path: path, pdf_hash: createHash("sha256").update(pdf).digest("hex") });
    for (let intento = 1; intento <= 3; intento++) {
      await actualizar({ estado: "enviando", intentos: intento });
      try {
        duranteSMTP = true;
        const result = await transport.sendMail(
          mensajeActa({
            numero: dto.numero,
            tipo: dto.tipo,
            nombre: dto.empleado.nombre,
            destinatario: envio.destinatario,
            url: `${origin}/firmar/${token}`,
            expires: envio.expires_at,
            pdf,
            solicitud: envio.id,
          }),
        );
        duranteSMTP = false;
        if (!result.accepted?.length) throw new Error("El servidor no aceptó el destinatario.");
        enviadoSMTP = true;
        await actualizar({
          estado: "enviado",
          enviado_at: new Date().toISOString(),
          message_id: result.messageId,
          error: null,
        });
        return { enviado: true, error: null, destinatario: envio.destinatario };
      } catch (error) {
        const failure = clasificarErrorCorreo(error);
        if (enviadoSMTP) throw error;
        if (!failure.transitorio || intento === 3) {
          await actualizar({
            estado: failure.incierto ? "incierto" : "error",
            error: failure.mensaje,
          });
          return { enviado: false, error: failure.mensaje, destinatario: envio.destinatario };
        }
        duranteSMTP = false;
        await new Promise((resolve) => setTimeout(resolve, 1000 * intento));
      }
    }
  } catch (error) {
    const mensaje =
      enviadoSMTP || duranteSMTP
        ? "El correo podría haberse enviado, pero no se confirmó el resultado. Revise antes de reenviar."
        : error instanceof Error
          ? error.message
          : "No se pudo preparar el correo.";
    await actualizar({
      estado: enviadoSMTP || duranteSMTP ? "incierto" : "error",
      error: mensaje,
    }).catch(() => undefined);
    return { enviado: false, error: mensaje, destinatario: envio.destinatario };
  }
  throw new Error("No se pudo completar el envío.");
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
