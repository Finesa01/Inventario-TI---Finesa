import { afterEach, describe, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { clasificarErrorCorreo, enviarCorreoConLimite, mensajeActa } from "@/lib/correo.server";
const mail = () =>
  mensajeActa({
    numero: 1,
    tipo: "entrega",
    nombre: "Prueba",
    destinatario: "prueba@finesa.com.co",
    url: "https://inventario.example.test/firmar/token-privado",
    expires: "2027-01-01T00:00:00Z",
    pdf: new Uint8Array([1]),
    solicitud: "prueba",
  });
function transporteSimulado(send: (data: { signal: AbortSignal }) => Promise<unknown>) {
  const close = vi.fn();
  let opciones: SMTPTransport.Options;
  vi.stubEnv("ACTAS_SMTP_PASSWORD", "clave-sintetica");
  vi.spyOn(nodemailer, "createTransport").mockImplementation((o) => {
    opciones = o as SMTPTransport.Options;
    return { sendMail: send, close } as unknown as ReturnType<typeof nodemailer.createTransport>;
  });
  return {
    close,
    command: (command: string) => {
      (opciones.logger as { debug: (...args: unknown[]) => void }).debug(
        { tnx: "client" },
        command,
      );
    },
    response: (response: string) => {
      (opciones.logger as { debug: (...args: unknown[]) => void }).debug(
        { tnx: "server" },
        response,
      );
    },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
describe("plazo y diagnóstico SMTP sin enviar correo", () => {
  it("aborta el intento completo y cierra el transporte al vencer el plazo", async () => {
    vi.useFakeTimers();
    const transport = transporteSimulado(
      ({ signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(Object.assign(new Error("clave-sintetica"), { code: "ABORT_ERR" })),
            { once: true },
          ),
        ),
    );
    const onProgress = vi.fn();
    const pending = enviarCorreoConLimite(mail(), { timeoutMs: 100, onProgress });
    transport.command("AUTH LOGIN");
    const outcome = pending.catch((e) => e);
    await vi.advanceTimersByTimeAsync(101);
    const error = await outcome;
    expect(error).toMatchObject({ code: "ETIMEDOUT", fase: "autenticando" });
    expect(error.message).not.toContain("clave-sintetica");
    expect(transport.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["ECONNRESET", "EPROTOCOL", "EMESSAGE"])(
    "un fallo %s después de DATA queda incierto sin rechazo SMTP",
    async (code) => {
      let reject!: (e: unknown) => void;
      const transport = transporteSimulado(
        () =>
          new Promise((_r, rej) => {
            reject = rej;
          }),
      );
      const pending = enviarCorreoConLimite(mail());
      transport.command("DATA");
      reject({ code, command: "CONN", response: "contenido-privado" });
      const error = await pending.catch((e) => e);
      expect(clasificarErrorCorreo(error)).toMatchObject({
        incierto: true,
        transitorio: false,
        fase: "transfiriendo",
      });
      expect(JSON.stringify(error)).not.toContain("contenido-privado");
      expect(transport.close).toHaveBeenCalledOnce();
    },
  );
  it("el observador solo recibe fases y nunca credenciales, direcciones o contenido", async () => {
    let resolve!: (v: unknown) => void;
    const transport = transporteSimulado(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const onProgress = vi.fn();
    const pending = enviarCorreoConLimite(mail(), { onProgress });
    transport.command("STARTTLS");
    transport.command("AUTH LOGIN");
    transport.command("Y2xhdmUtc2ludGV0aWNh");
    transport.command("MAIL FROM:<privado@example.test>");
    transport.command("RCPT TO:<prueba@example.test>");
    transport.command("DATA");
    transport.response("250 Remitente aceptado");
    transport.response("250 Destinatario aceptado");
    expect(onProgress).toHaveBeenLastCalledWith("transfiriendo");
    transport.response("354 Enviar contenido");
    transport.command("contenido-privado /firmar/token-privado");
    transport.response("250 Aceptado por el servidor");
    resolve({ accepted: ["prueba@example.test"], messageId: "test" });
    await pending;
    expect(onProgress.mock.calls.map(([fase]) => fase)).toEqual([
      "conectando",
      "negociando_tls",
      "autenticando",
      "remitente",
      "destinatario",
      "transfiriendo",
      "confirmando",
    ]);
    expect(transport.close).toHaveBeenCalledOnce();
  });
  it("la cancelación del trabajo cancela también el intento SMTP", async () => {
    const controller = new AbortController();
    const transport = transporteSimulado(
      ({ signal }) =>
        new Promise((_r, reject) =>
          signal.addEventListener("abort", () => reject({ code: "ABORT_ERR" }), { once: true }),
        ),
    );
    const pending = enviarCorreoConLimite(mail(), { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "ETIMEDOUT", fase: "conectando" });
    expect(transport.close).toHaveBeenCalledOnce();
  });
  it("una denegación del destinatario es definitiva y no filtra la respuesta SMTP", async () => {
    const transport = transporteSimulado(async () => {
      throw Object.assign(new Error("Rechazado"), {
        code: "ESOCKET",
        responseCode: 550,
        response: "persona-privada@example.test",
      });
    });
    const error = await enviarCorreoConLimite(mail()).catch((e) => e);
    expect(clasificarErrorCorreo(error)).toMatchObject({
      incierto: false,
      transitorio: false,
      codigo: "SMTP_550",
    });
    expect(error.message).not.toContain("persona-privada");
    expect(transport.close).toHaveBeenCalledOnce();
  });
  it("conserva el código original de un corte y elimina los detalles de conexión", async () => {
    const transport = transporteSimulado(async () => {
      throw Object.assign(new Error("detalle-privado"), {
        code: "ESOCKET",
        originalCode: "ECONNRESET",
        response: "detalle-privado",
      });
    });
    const error = await enviarCorreoConLimite(mail()).catch((e) => e);
    expect(error).toMatchObject({ code: "ECONNRESET", fase: "conectando" });
    expect(error.message).not.toContain("detalle-privado");
    expect(clasificarErrorCorreo(error)).toMatchObject({ transitorio: true, incierto: false });
    expect(transport.close).toHaveBeenCalledOnce();
  });
});
