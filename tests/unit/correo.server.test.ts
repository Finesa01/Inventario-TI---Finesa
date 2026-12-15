import { afterEach, describe, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import { correoCorporativoValido } from "@/lib/aceptacion";
import {
  buzonCorreo,
  clasificarErrorCorreo,
  mensajeActa,
  transporteCorreo,
} from "@/lib/correo.server";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("correo de actas", () => {
  it("conserva el servidor original con resolución del sistema y TLS obligatorio", () => {
    vi.stubEnv("ACTAS_SMTP_PASSWORD", "test-only");
    vi.stubEnv("ACTAS_SMTP_HOST", "");
    vi.stubEnv("ACTAS_SMTP_NAME", "");
    vi.stubEnv("ACTAS_SMTP_USER", "");
    const create = vi.spyOn(nodemailer, "createTransport");
    const transport = transporteCorreo();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp-mail.outlook.com",
        getSocket: expect.any(Function),
        port: 587,
        secure: false,
        requireTLS: true,
        auth: { user: "automatizacionti@finesa.com.co", pass: "test-only" },
        tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
        socketTimeout: 25_000,
        logger: false,
        debug: false,
      }),
    );
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("name");
    transport.close();
  });
  it("respeta el servidor y la identidad configurados por Plataforma", () => {
    vi.stubEnv("ACTAS_SMTP_PASSWORD", "test-only");
    vi.stubEnv("ACTAS_SMTP_HOST", "smtp.example.test");
    vi.stubEnv("ACTAS_SMTP_NAME", "inventario.example.test");
    vi.stubEnv("ACTAS_SMTP_USER", " BUZON.PRUEBA@FINESA.COM.CO ");
    const create = vi.spyOn(nodemailer, "createTransport");
    const transport = transporteCorreo();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.example.test",
        name: "inventario.example.test",
        auth: { user: "buzon.prueba@finesa.com.co", pass: "test-only" },
      }),
    );
    transport.close();
  });
  it.each(["externo@example.com", "a@finesa.com.co\r\nBcc: b@finesa.com.co", " "])(
    "rechaza un remitente SMTP inválido sin divulgar su contenido",
    (user) => {
      vi.stubEnv("ACTAS_SMTP_USER", user);
      expect(() => buzonCorreo()).toThrow(
        "Configure ACTAS_SMTP_USER con un buzón válido @finesa.com.co.",
      );
    },
  );
  it("identifica la falta de respuesta SMTP sin divulgar datos del servidor", () => {
    const result = clasificarErrorCorreo({
      code: "ETIMEDOUT",
      command: "CONN",
      message: "secreto",
    });
    expect(result).toMatchObject({ incierto: false, transitorio: true });
    expect(result.mensaje).toContain("tiempo límite");
    expect(result.mensaje).not.toContain("secreto");
  });
  it("muestra la causa de un corte envuelto en ESOCKET sin atribuir su origen", () => {
    const result = clasificarErrorCorreo({
      code: "ESOCKET",
      originalCode: "ECONNRESET",
      fase: "negociando_tls",
    });
    expect(result).toMatchObject({ codigo: "ECONNRESET", transitorio: true, incierto: false });
    expect(result.mensaje).toContain("conexión cifrada");
    expect(result.mensaje).not.toContain("Plataforma");
  });
  it("un certificado inválido envuelto en ESOCKET no es un fallo transitorio", () => {
    const result = clasificarErrorCorreo({
      code: "ESOCKET",
      originalCode: "CERT_HAS_EXPIRED",
      fase: "negociando_tls",
    });
    expect(result).toMatchObject({
      codigo: "CERT_HAS_EXPIRED",
      transitorio: false,
      incierto: false,
    });
    expect(result.mensaje).toContain("certificado");
  });
  it("descarta códigos originales no permitidos sin revelar su contenido", () => {
    const result = clasificarErrorCorreo({
      code: "ESOCKET",
      originalCode: "secreto /firmar/token-privado",
      fase: "negociando_tls",
    });
    expect(result.codigo).toBe("ESOCKET");
    expect(JSON.stringify(result)).not.toContain("secreto");
  });
  it.each(["ANA@FINESA.COM.CO", " ana.perez@finesa.com.co "])("acepta %s", (v) =>
    expect(correoCorporativoValido(v)).toBe(true),
  );
  it.each([
    null,
    "",
    "a@finesa.com.co.evil",
    "a\n@finesa.com.co",
    "a..b@finesa.com.co",
    "a@gmail.com",
  ])("rechaza %s", (v) => expect(correoCorporativoValido(v)).toBe(false));
  it("no repite una entrega incierta ni revela la respuesta del servidor", () => {
    expect(
      clasificarErrorCorreo({ code: "ETIMEDOUT", command: "DATA", message: "secreto" }),
    ).toMatchObject({ incierto: true, transitorio: false });
    expect(
      clasificarErrorCorreo({ code: "EAUTH", responseCode: 535, response: "secreto" }),
    ).toMatchObject({ incierto: false, transitorio: false });
    expect(
      JSON.stringify(clasificarErrorCorreo({ code: "EAUTH", response: "secreto" })),
    ).not.toContain("secreto");
    expect(clasificarErrorCorreo({ responseCode: 451 })).toMatchObject({ transitorio: true });
  });
  it("escapa datos y mantiene adjunto y Message-ID estables", () => {
    vi.stubEnv("ACTAS_SMTP_USER", " BUZON.PRUEBA@FINESA.COM.CO ");
    const mail = mensajeActa({
      numero: 1,
      tipo: "entrega",
      nombre: '<script>"Ana"</script>',
      destinatario: "ana@finesa.com.co",
      url: "http://172.18.150.139:8080/firmar/abc",
      expires: "2026-12-13T12:00:00Z",
      pdf: new Uint8Array([1, 2]),
      solicitud: "abc",
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("Revisar y aceptar acta");
    expect(mail.attachments).toHaveLength(1);
    expect(mail.messageId).toBe("<acta-abc@finesa.com.co>");
    expect(mail.from.address).toBe("buzon.prueba@finesa.com.co");
  });
});
