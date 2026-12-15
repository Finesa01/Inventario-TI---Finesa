import { resolveLocalRuntime } from "./local-runtime.mjs";
import { readSmtpConfig } from "./smtp-config.mjs";
import { buzonCorreo, transporteCorreo, clasificarErrorCorreo } from "../src/lib/correo.server.ts";

Object.assign(process.env, readSmtpConfig(resolveLocalRuntime()));
let transport;
let fase = "conectando";
const inicio = Date.now();
const diagnostico = process.argv.includes("--diagnose");
const tiposTiempoLimite = new Set([
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "SOCKET_TIMEOUT",
]);
const registrarDiagnostico = (evento) =>
  console.log(JSON.stringify({ ...evento, transcurridoMs: Date.now() - inicio }));
try {
  transport = transporteCorreo((next) => {
    fase = next;
    if (diagnostico) registrarDiagnostico({ fase });
  });
  if (diagnostico) {
    // SMTPTransport copia getSocket al construirse; observar el método que realmente invoca.
    const smtp = transport.transporter;
    const getSocket = smtp.getSocket;
    smtp.getSocket = function (options, callback) {
      return getSocket.call(this, options, (error, socketOptions) => {
        const socket = socketOptions?.connection;
        if (!error && socket)
          registrarDiagnostico({
            evento: "tcp_conectado",
            ipLocal: socket.localAddress,
            puertoLocal: socket.localPort,
            ipRemota: socket.remoteAddress,
            puertoRemoto: socket.remotePort,
          });
        callback(error, socketOptions);
      });
    };
    const logger = smtp.options.logger;
    const info = logger.info;
    logger.info = function (data, message, ...args) {
      // Evento interno de Nodemailer: nunca conservar respuestas SMTP ni mensajes arbitrarios.
      if (data?.tnx === "smtp" && message === "Connection upgraded with STARTTLS")
        registrarDiagnostico({ evento: "tls_establecido" });
      return info.call(this, data, message, ...args);
    };
  }
  if (process.argv.includes("--send-test")) {
    const result = await transport.sendMail({
      from: { name: "Finesa · Inventario TI", address: buzonCorreo() },
      to: buzonCorreo(),
      subject: "Prueba técnica de envío de actas · Sin acción requerida",
      text: "Prueba controlada del envío SMTP de Finesa Inventario TI. Este mensaje no corresponde a un acta real y no registra ninguna firma ni movimiento de inventario.",
    });
    console.log(
      result.accepted.length
        ? "Mensaje de prueba aceptado por SMTP para el mismo buzón configurado."
        : "El destinatario de prueba fue rechazado.",
    );
    if (!result.accepted.length) process.exitCode = 1;
  } else {
    await transport.verify();
    console.log("Conexión STARTTLS y autenticación SMTP verificadas.");
  }
} catch (error) {
  const fallo = clasificarErrorCorreo({
    code: error?.code,
    originalCode: error?.originalCode,
    responseCode: error?.responseCode,
    fase,
  });
  console.error(fallo.mensaje);
  console.error(
    JSON.stringify({
      codigo: fallo.codigo,
      fase,
      ...(diagnostico && tiposTiempoLimite.has(error?.timeoutType)
        ? { timeoutType: error.timeoutType }
        : {}),
      transcurridoMs: Date.now() - inicio,
    }),
  );
  process.exitCode = 1;
} finally {
  transport?.close();
}
