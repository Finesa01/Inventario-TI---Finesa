import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { correoCorporativoValido } from "./aceptacion.ts";
import { conectarSmtpSistema } from "./smtp-socket.server.ts";

export type FaseCorreo =
  | "conectando"
  | "negociando_tls"
  | "autenticando"
  | "remitente"
  | "destinatario"
  | "transfiriendo"
  | "confirmando";

/** Consume el diagnóstico de la biblioteca sin escribir ni conservar su contenido. */
function observarProtocolo(onProgress: (fase: FaseCorreo) => void) {
  let fase: FaseCorreo = "conectando";
  const cambiar = (next: FaseCorreo) => {
    if (next !== fase) {
      fase = next;
      onProgress(next);
    }
  };
  const observar = (...args: unknown[]) => {
    const data = args[0] as { tnx?: string } | undefined;
    const message = typeof args[1] === "string" ? args[1] : "";
    if (data?.tnx === "client") {
      if (/^STARTTLS\b/.test(message)) cambiar("negociando_tls");
      else if (/^AUTH\b/.test(message)) cambiar("autenticando");
      else if (/^MAIL FROM:/.test(message)) cambiar("remitente");
      else if (/^RCPT TO:/.test(message)) cambiar("destinatario");
      else if (/^DATA\b/.test(message)) cambiar("transfiriendo");
    }
  };
  return {
    level: () => {},
    trace: observar,
    debug: observar,
    info: observar,
    warn: observar,
    error: observar,
    fatal: observar,
  };
}

export function buzonCorreo() {
  const user = (process.env["ACTAS_SMTP_USER"] || "automatizacionti@finesa.com.co")
    .trim()
    .toLowerCase();
  if (!correoCorporativoValido(user))
    throw new Error("Configure ACTAS_SMTP_USER con un buzón válido @finesa.com.co.");
  return user;
}

export function transporteCorreo(onProgress?: (fase: FaseCorreo) => void) {
  const password = process.env["ACTAS_SMTP_PASSWORD"];
  if (!password)
    throw new Error("Configure el envío SMTP de actas en la instalación del servidor.");
  return nodemailer.createTransport({
    host: process.env["ACTAS_SMTP_HOST"] || "smtp-mail.outlook.com",
    ...(process.env["ACTAS_SMTP_NAME"] ? { name: process.env["ACTAS_SMTP_NAME"] } : {}),
    getSocket: conectarSmtpSistema,
    port: 587,
    secure: false,
    requireTLS: true,
    auth: { user: buzonCorreo(), pass: password },
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 25_000,
    dnsTimeout: 10_000,
    logger: onProgress ? observarProtocolo(onProgress) : false,
    debug: Boolean(onProgress),
    disableFileAccess: true,
    disableUrlAccess: true,
  } satisfies SMTPTransport.Options);
}

const codigosSeguros = new Set([
  "ETIMEDOUT",
  "ECONNECTION",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ESOCKET",
  "EDNS",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAUTH",
  "EENVELOPE",
  "EMESSAGE",
  "ESTREAM",
  "EPROTOCOL",
  "ABORT_ERR",
  "ETLS",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
const fases: FaseCorreo[] = [
  "conectando",
  "negociando_tls",
  "autenticando",
  "remitente",
  "destinatario",
  "transfiriendo",
  "confirmando",
];

/** Nodemailer envuelve errores de red y certificados en ESOCKET; conservar sólo códigos conocidos. */
function codigoErrorCorreo(error: { code?: string; originalCode?: string }) {
  if (
    ["ESOCKET", "ETLS"].includes(error?.code ?? "") &&
    codigosSeguros.has(error?.originalCode ?? "")
  )
    return error.originalCode!;
  return codigosSeguros.has(error?.code ?? "") ? error.code! : "SMTP_ERROR";
}

export function clasificarErrorCorreo(error: unknown) {
  const e = error as {
    code?: string;
    originalCode?: string;
    responseCode?: number;
    command?: string;
    fase?: FaseCorreo;
  };
  const codigoSistema = codigoErrorCorreo(e);
  const code =
    typeof e?.responseCode === "number" && e.responseCode >= 400 && e.responseCode <= 599
      ? e.responseCode
      : undefined;
  const fase = fases.includes(e?.fase as FaseCorreo) ? e.fase : undefined;
  const network = [
    "ETIMEDOUT",
    "ECONNECTION",
    "ECONNRESET",
    "ECONNREFUSED",
    "EPIPE",
    "ESOCKET",
    "ABORT_ERR",
  ].includes(codigoSistema);
  const datosIniciados = fase
    ? ["transfiriendo", "confirmando"].includes(fase)
    : !["CONN", "EHLO", "HELO", "STARTTLS", "AUTH", "MAIL FROM", "RCPT TO"].some((command) =>
        e?.command?.startsWith(command),
      );
  // Una desconexión durante DATA puede ocultar una entrega. No repetir automáticamente.
  const incierto = !code && datosIniciados;
  const transitorio =
    !incierto &&
    (code ? code < 500 : network || ["EDNS", "ENOTFOUND", "EAI_AGAIN"].includes(codigoSistema));
  const codigo = code ? `SMTP_${code}` : codigoSistema;
  const paso =
    fase === "autenticando"
      ? " al autenticar el buzón"
      : fase === "destinatario"
        ? " al comprobar el destinatario"
        : fase === "remitente"
          ? " al autorizar el remitente"
          : fase === "negociando_tls"
            ? " al establecer la conexión cifrada"
            : "";
  const mensaje = incierto
    ? "No se pudo confirmar la respuesta SMTP. El correo podría haberse entregado; revise antes de reenviar."
    : codigoSistema === "EAUTH" || code === 535
      ? "El servidor SMTP rechazó la autenticación del buzón. Revise sus credenciales y la habilitación de SMTP AUTH."
      : ["ETIMEDOUT", "ABORT_ERR"].includes(codigoSistema)
        ? `El servidor de correo no respondió dentro del tiempo límite${paso}. El acta está guardada; reintente desde su detalle.`
        : network
          ? `Se interrumpió la conexión con el servidor de correo${paso}. El acta está guardada; reintente desde su detalle. Este error no identifica por sí solo el origen del corte.`
          : ["EDNS", "ENOTFOUND", "EAI_AGAIN"].includes(codigoSistema)
            ? "No se pudo resolver la dirección del servidor de correo. Revise el DNS con Plataforma."
            : codigo.includes("CERT") ||
                codigo === "ETLS" ||
                codigo === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
              ? "No se pudo validar la conexión cifrada del servidor de correo. Revise el certificado con Plataforma."
              : `No se pudo enviar el correo${code ? ` (SMTP ${code})` : ""}${paso}. Revise la configuración del buzón con Plataforma.`;
  return { incierto, transitorio, mensaje, codigo, fase };
}

/** El plazo abarca autenticación, transferencia y confirmación; abortar cierra la conexión SMTP. */
export async function enviarCorreoConLimite(
  mensaje: ReturnType<typeof mensajeActa>,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    onProgress?: (fase: FaseCorreo) => void;
  } = {},
) {
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  let fase: FaseCorreo = "conectando";
  const transport = transporteCorreo((next) => {
    fase = next;
    options.onProgress?.(next);
  });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  try {
    options.onProgress?.(fase);
    signal.throwIfAborted();
    const result = await transport.sendMail({ ...mensaje, signal } as typeof mensaje);
    fase = "confirmando";
    options.onProgress?.(fase);
    return result;
  } catch (error) {
    const e = error as { code?: string; originalCode?: string; responseCode?: number };
    const code = signal.aborted ? "ETIMEDOUT" : codigoErrorCorreo(e);
    const safe = { code, responseCode: e?.responseCode, fase };
    throw Object.assign(new Error(clasificarErrorCorreo(safe).mensaje), safe);
  } finally {
    clearTimeout(timer);
    transport.close();
  }
}

function escapar(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );
}

export function mensajeActa(opts: {
  numero: number;
  tipo: string;
  nombre: string;
  destinatario: string;
  url: string;
  expires: string;
  pdf: Uint8Array;
  solicitud: string;
}) {
  const vence = new Date(opts.expires).toLocaleString("es-CO", { timeZone: "America/Bogota" });
  const texto = `Hola ${opts.nombre}.\nAdjuntamos el acta de ${opts.tipo} #${opts.numero}, pendiente de su aceptación.\nRevise el documento y confirme su aceptación: ${opts.url}\nEl enlace vence el ${vence} (hora de Colombia), 72 horas después de su generación. Conéctese a la red corporativa o VPN autorizada.\nAbrir el enlace o responder este correo no firma el acta. La aceptación se registra únicamente al pulsar «Aceptar y firmar» en la página.`;
  return {
    from: { name: "Finesa · Inventario TI", address: buzonCorreo() },
    to: opts.destinatario,
    messageId: `<acta-${opts.solicitud}@finesa.com.co>`,
    subject: `Acta de ${opts.tipo} #${opts.numero} · Pendiente de aceptación`,
    text: texto,
    html: `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Acta pendiente de aceptación</title></head><body style="font-family:Arial,sans-serif;color:#142538;line-height:1.6"><h1>Acta #${opts.numero}</h1><p>Hola ${escapar(opts.nombre)}.</p><p>Adjuntamos el acta de ${escapar(opts.tipo)}, pendiente de su aceptación.</p><p><a href="${escapar(opts.url)}" style="display:inline-block;background:#12345a;color:white;padding:14px 22px;border-radius:6px">Revisar y aceptar acta</a></p><p>Vence el ${escapar(vence)} (hora de Colombia). Vigencia: 72 horas.</p><p>Conéctese a la red corporativa o VPN autorizada.</p><p>Abrir el enlace o responder este correo no firma el acta. Revise el documento y pulse «Aceptar y firmar» en la página.</p></body></html>`,
    attachments: [
      {
        filename: `acta-${opts.numero}-pendiente.pdf`,
        content: Buffer.from(opts.pdf),
        contentType: "application/pdf",
      },
    ],
  };
}
