import { createConnection } from "node:net";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

/** Usa el resolvedor IPv4 del sistema; no fija las IP cambiantes de Microsoft. */
export const conectarSmtpSistema: NonNullable<SMTPTransport.Options["getSocket"]> = (
  options,
  callback,
) => {
  const socket = createConnection({
    host: options.host || "smtp-mail.outlook.com",
    port: Number(options.port || 587),
    family: 4,
  });
  let terminado = false;
  const terminar = (error?: Error) => {
    if (terminado) return;
    terminado = true;
    clearTimeout(timer);
    socket.removeListener("error", fallo);
    socket.removeListener("connect", conectado);
    if (error) {
      socket.destroy();
      callback(error);
    } else {
      // Nodemailer conserva el hostname configurado para STARTTLS y la validación TLS.
      callback(null, { connection: socket });
    }
  };
  const fallo = (error: Error) => terminar(error);
  const conectado = () => terminar();
  const timer = setTimeout(
    () => terminar(Object.assign(new Error("SMTP connection timed out"), { code: "ETIMEDOUT" })),
    options.connectionTimeout || 15_000,
  );
  socket.once("error", fallo);
  socket.once("connect", conectado);
};
