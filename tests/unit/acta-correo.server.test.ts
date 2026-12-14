import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { crearSupabaseMock, type SupabaseMock } from "../helpers/supabase-mock";
const h = vi.hoisted(() => ({
  send: vi.fn(),
  generar: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));
vi.mock("@/lib/signature-origin.server", () => ({
  signatureOrigin: () => "http://172.18.150.139:8080",
}));
vi.mock("@/lib/firmas.server", () => ({
  generarPdf: h.generar,
  actaDTO: () => ({ numero: 1, tipo: "entrega", empleado: { nombre: "Ana" } }),
}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: h.send }) } }));
import { enviarActaServidor } from "@/lib/acta-correo.server";
type Admin = Parameters<typeof enviarActaServidor>[0];
const ACTA = "a0000000-0000-4000-8000-000000000001";
describe("envío durable de actas", () => {
  let sb: SupabaseMock;
  beforeEach(() => {
    vi.stubEnv("ACTAS_SMTP_PASSWORD", "test-only");
    vi.useFakeTimers();
    vi.clearAllMocks();
    sb = crearSupabaseMock({
      onRpc: () => ({
        data: {
          nuevo: true,
          envio: {
            id: ACTA,
            acta_id: ACTA,
            destinatario: "ana@finesa.com.co",
            expires_at: "2026-12-13T12:00:00Z",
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
    vi.unstubAllEnvs();
  });
  const enviar = () => enviarActaServidor(sb.client as unknown as Admin, ACTA, ACTA, ACTA);
  it("persiste documento e intento antes de SMTP y no devuelve tokens", async () => {
    h.send.mockImplementation(async () => {
      expect(sb.queries.some((q) => JSON.stringify(q.payload).includes("enviando"))).toBe(true);
      return { accepted: ["ana@finesa.com.co"], messageId: "mail-1" };
    });
    const result = await enviar();
    expect(result.enviado).toBe(true);
    expect(result).not.toHaveProperty("token");
    expect(sb.storageUpload).toHaveBeenCalledOnce();
  });
  it("reintenta solo tres veces errores transitorios con el mismo mensaje", async () => {
    h.send.mockRejectedValue({ responseCode: 451 });
    const pending = enviar();
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(result.enviado).toBe(false);
    expect(h.send.mock.calls[0]![0].messageId).toBe(h.send.mock.calls[2]![0].messageId);
  });
  it("no reintenta la autenticación rechazada", async () => {
    h.send.mockRejectedValue({ code: "EAUTH", responseCode: 535 });
    expect((await enviar()).enviado).toBe(false);
    expect(h.send).toHaveBeenCalledOnce();
  });
  it("un timeout en DATA queda incierto sin repetir el correo", async () => {
    h.send.mockRejectedValue({ code: "ETIMEDOUT", command: "DATA" });
    expect((await enviar()).error).toContain("podría");
    expect(h.send).toHaveBeenCalledOnce();
  });
  it("un request repetido tras reinicio no vuelve a enviar", async () => {
    sb.setOnRpc(() => ({
      data: {
        nuevo: false,
        envio: { estado: "enviado", destinatario: "ana@finesa.com.co", error: null },
      },
    }));
    expect((await enviar()).enviado).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
  });
});
