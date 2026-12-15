import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { crearSupabaseMock, type SupabaseMock } from "../helpers/supabase-mock";
const h = vi.hoisted(() => ({ send: vi.fn(), generar: vi.fn() }));
vi.mock("@/lib/signature-origin.server", () => ({
  signatureOrigin: () => "http://172.18.150.139:8080",
}));
vi.mock("@/lib/firmas.server", () => ({
  generarPdf: h.generar,
  actaDTO: () => ({ numero: 1, tipo: "entrega", empleado: { nombre: "Ana" } }),
}));
vi.mock("@/lib/correo.server", async (original) => ({
  ...(await original<typeof import("@/lib/correo.server")>()),
  enviarCorreoConLimite: h.send,
}));
import { enviarActaServidor, esperarEnviosActa } from "@/lib/acta-correo.server";
type Admin = Parameters<typeof enviarActaServidor>[0];
const ACTA = "a0000000-0000-4000-8000-000000000001";

describe("envío de actas en segundo plano", () => {
  let sb: SupabaseMock;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    h.generar.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
    sb = crearSupabaseMock({
      onRpc: () => ({
        data: {
          nuevo: true,
          envio: {
            id: ACTA,
            acta_id: ACTA,
            destinatario: "ana@finesa.com.co",
            expires_at: "2027-01-01T12:00:00Z",
            snapshot: { acta: { tecnico_firma_path: "tecnico.png" } },
          },
        },
      }),
      onQuery: () => ({ data: { id: ACTA } }),
    });
    sb.storageDownload.mockResolvedValue({ data: new Blob([new Uint8Array([1])]), error: null });
    h.send.mockReset().mockResolvedValue({ accepted: ["ana@finesa.com.co"], messageId: "mail-1" });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const enviar = () => enviarActaServidor(sb.client as unknown as Admin, ACTA, ACTA, ACTA);
  const terminar = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    await esperarEnviosActa();
  };
  const ultimoEstado = () => sb.find("acta_correos", "update").at(-1)?.payload;
  it("retorna tras persistir la solicitud, antes de generar el PDF o enviar SMTP", async () => {
    const result = await enviar();
    expect(sb.rpcs[0]?.name).toBe("preparar_correo_acta");
    expect(result).toMatchObject({ enviado: false, enProceso: true, solicitudId: ACTA });
    expect(result).not.toHaveProperty("token");
    expect(h.generar).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    await terminar();
    expect(ultimoEstado()).toMatchObject({ estado: "enviado", message_id: "mail-1" });
  });
  it("persiste documento e intento antes de SMTP", async () => {
    h.send.mockImplementation(async () => {
      expect(sb.storageUpload).toHaveBeenCalledOnce();
      expect(sb.queries.some((q) => JSON.stringify(q.payload).includes("pdf_hash"))).toBe(true);
      expect(sb.queries.some((q) => JSON.stringify(q.payload).includes("enviando"))).toBe(true);
      return { accepted: ["ana@finesa.com.co"], messageId: "mail-1" };
    });
    await enviar();
    await terminar();
    expect(ultimoEstado()).toMatchObject({ estado: "enviado" });
  });
  it("limita a tres intentos los errores temporales conservando mensaje y acta", async () => {
    h.send.mockRejectedValue({ responseCode: 451, fase: "remitente" });
    await enviar();
    await terminar(4000);
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(new Set(h.send.mock.calls.map(([mail]) => mail.messageId)).size).toBe(1);
    expect(sb.storageUpload).toHaveBeenCalledOnce();
    expect(ultimoEstado()).toMatchObject({ estado: "error", codigo_error: "SMTP_451" });
  });
  it("recupera el envío en el tercer intento sin repetir la solicitud ni el PDF", async () => {
    h.send
      .mockRejectedValueOnce({ code: "ETIMEDOUT", fase: "negociando_tls" })
      .mockRejectedValueOnce({ code: "ESOCKET", fase: "autenticando" });
    await enviar();
    await terminar(4000);
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(sb.rpcs.filter((r) => r.name === "preparar_correo_acta")).toHaveLength(1);
    expect(sb.storageUpload).toHaveBeenCalledOnce();
    expect(new Set(h.send.mock.calls.map(([mail]) => mail.messageId)).size).toBe(1);
    expect(ultimoEstado()).toMatchObject({ estado: "enviado", error: null, codigo_error: null });
  });
  it("no reintenta autenticación rechazada y conserva diagnóstico seguro", async () => {
    h.send.mockRejectedValue({
      code: "EAUTH",
      responseCode: 535,
      fase: "autenticando",
      response: "secreto",
    });
    await enviar();
    await terminar();
    expect(h.send).toHaveBeenCalledOnce();
    expect(ultimoEstado()).toMatchObject({
      estado: "error",
      fase: "autenticando",
      codigo_error: "SMTP_535",
    });
    expect(JSON.stringify(sb.queries)).not.toContain("secreto");
  });
  it("una desconexión tras DATA queda incierta aunque la biblioteca reporte CONN", async () => {
    h.send.mockRejectedValue({ code: "ETIMEDOUT", command: "CONN", fase: "transfiriendo" });
    await enviar();
    await terminar();
    expect(h.send).toHaveBeenCalledOnce();
    expect(ultimoEstado()).toMatchObject({ estado: "incierto" });
  });
  it("una solicitud repetida no arranca otro trabajo", async () => {
    sb.setOnRpc(() => ({
      data: {
        nuevo: false,
        envio: { id: ACTA, estado: "enviando", destinatario: "ana@finesa.com.co", error: null },
      },
    }));
    expect(await enviar()).toMatchObject({ enProceso: true, solicitudId: ACTA });
    await terminar();
    expect(h.send).not.toHaveBeenCalled();
  });
  it("si SMTP acepta y falla el registro, conserva resultado incierto sin repetir", async () => {
    sb.setOnQuery((q) =>
      JSON.stringify(q.payload).includes('"estado":"enviado"')
        ? { error: { message: "No disponible" } }
        : { data: { id: ACTA } },
    );
    await enviar();
    await terminar();
    expect(h.send).toHaveBeenCalledOnce();
    expect(ultimoEstado()).toMatchObject({ estado: "incierto", codigo_error: "ENVIO_INCIERTO" });
  });
  it("no lanza trabajo si no pudo persistir la solicitud", async () => {
    sb.setOnRpc(() => ({ error: { message: "Envío en proceso" } }));
    await expect(enviar()).rejects.toThrow("Envío en proceso");
    await terminar();
    expect(h.send).not.toHaveBeenCalled();
  });
  it("una preparación detenida termina y una respuesta tardía no envía correo", async () => {
    let resolver!: (pdf: Uint8Array) => void;
    h.generar.mockReturnValue(
      new Promise<Uint8Array>((resolve) => {
        resolver = resolve;
      }),
    );
    await enviar();
    await terminar(120_001);
    expect(ultimoEstado()).toMatchObject({ estado: "error", codigo_error: "PLAZO_PROCESO" });
    resolver(new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.send).not.toHaveBeenCalled();
    expect(sb.storageUpload).not.toHaveBeenCalled();
  });
  it("un rechazo de actualización antes del intento no contacta SMTP", async () => {
    sb.setOnQuery((q) =>
      JSON.stringify(q.payload).includes('"enviando"')
        ? { error: { message: "No disponible" } }
        : { data: { id: ACTA } },
    );
    await enviar();
    await terminar();
    expect(h.send).not.toHaveBeenCalled();
    expect(ultimoEstado()).toMatchObject({ estado: "error" });
  });
});
