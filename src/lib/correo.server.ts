import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

export function transporteCorreo() {
  const password = process.env["ACTAS_SMTP_PASSWORD"];
  if (!password)
    throw new Error("Configure el envío SMTP de actas en la instalación del servidor.");
  return nodemailer.createTransport({
    host: process.env["ACTAS_SMTP_HOST"] || "smtp.office365.com",
    // Windows y los contenedores no siempre tienen un nombre DNS para EHLO.
    name: process.env["ACTAS_SMTP_NAME"] || "finesa-inventario.local",
    port: 587,
    secure: false,
    requireTLS: true,
    auth: { user: "notificaciones@finesa.com.co", pass: password },
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 60_000,
    dnsTimeout: 10_000,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  } satisfies SMTPTransport.Options);
}

export function clasificarErrorCorreo(error: unknown) {
  const e = error as { code?: string; responseCode?: number; command?: string };
  const code = e?.responseCode;
  // Una desconexión durante DATA puede ocultar una entrega. No repetir automáticamente.
  const incierto =
    !code &&
    !["CONN", "EHLO", "HELO", "STARTTLS", "AUTH", "MAIL FROM", "RCPT TO"].some((command) =>
      e?.command?.startsWith(command),
    ) &&
    ["ETIMEDOUT", "ECONNECTION", "ESOCKET"].includes(e?.code ?? "");
  const transitorio =
    !incierto &&
    ((!!code && code >= 400 && code < 500) ||
      ["ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS"].includes(e?.code ?? ""));
  const mensaje = incierto
    ? "No se pudo confirmar la respuesta SMTP. El correo podría haberse entregado; revise antes de reenviar."
    : e?.code === "EAUTH" || code === 535
      ? "El servidor SMTP rechazó la autenticación del buzón. Revise sus credenciales y la habilitación de SMTP AUTH."
      : e?.code === "ETIMEDOUT"
        ? "El servidor de correo no respondió dentro del tiempo límite. Revise la conexión con Microsoft 365 y reintente el envío desde esta acta."
        : `No se pudo enviar el correo${code ? ` (SMTP ${code})` : ""}. Revise la conexión y configuración del buzón.`;
  return { incierto, transitorio, mensaje };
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
    from: { name: "Finesa · Inventario TI", address: "notificaciones@finesa.com.co" },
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
