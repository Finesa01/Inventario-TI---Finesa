import { describe, expect, it } from "vitest";
import { correoCorporativoValido } from "@/lib/aceptacion";
import { clasificarErrorCorreo, mensajeActa } from "@/lib/correo.server";
describe("correo de actas", () => {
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
  });
});
