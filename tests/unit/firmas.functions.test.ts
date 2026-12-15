import { beforeEach, describe, expect, it, vi } from "vitest";
import { crearSupabaseMock } from "../helpers/supabase-mock";
const h = vi.hoisted(() => ({
  admin: null as unknown as { client: Record<string, unknown> },
  consultar: vi.fn(),
  enviar: vi.fn(),
  ejecutar: vi.fn(),
  copiar: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_t, p) => h.admin.client[p as string] }),
}));
vi.mock("@/lib/acta-correo.server", () => ({
  consultarAceptacion: h.consultar,
  enviarActaServidor: h.enviar,
}));
vi.mock("@/lib/firma-tecnico.server", () => ({ copiarFirmaTecnico: h.copiar }));
vi.mock("@/lib/firmas.server", () => ({
  ejecutarFirma: h.ejecutar,
  actaDTO: (v: unknown) => v,
  clientIp: () => "172.18.150.20",
}));
vi.mock("@/lib/security.server", () => ({ checkRateLimit: () => ({ allowed: true }) }));
vi.mock("@/lib/browser-backend.server", () => ({
  browserStorageUrl: (value: string) => `/api/backend${new URL(value).pathname}`,
}));
import {
  obtenerActaPorToken,
  firmarConToken,
  reenviarActa,
  crearYEnviarActa,
  estadoCorreoActa,
  urlArchivo,
} from "@/lib/firmas.functions";
const ACTA = "a0000000-0000-4000-8000-000000000001",
  TOKEN = "a".repeat(64);
type Fn = (opts: { data: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const call = async (fn: unknown, data: unknown, context?: unknown) => (fn as Fn)({ data, context });
beforeEach(() => {
  vi.clearAllMocks();
  h.admin = crearSupabaseMock() as unknown as typeof h.admin;
  h.consultar.mockResolvedValue({
    aceptada: false,
    envio: { acta_id: ACTA, destinatario: "ana@finesa.com.co", pdf_hash: "b".repeat(64) },
  });
  h.ejecutar.mockResolvedValue({ ok: true });
});
describe("aceptación expresa por correo", () => {
  it.each([false, undefined])("rechaza aceptación %s", async (acepto) => {
    await expect(call(firmarConToken, { token: TOKEN, acepto })).rejects.toThrow();
    expect(h.consultar).not.toHaveBeenCalled();
  });
  it("confirma sin imagen ni IP declarada por el navegador", async () => {
    await call(firmarConToken, { token: TOKEN, acepto: true, ip: "1.2.3.4" });
    expect(h.ejecutar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actaId: ACTA,
        actorId: null,
        tokenFirma: TOKEN,
        correo: "ana@finesa.com.co",
      }),
    );
    expect(h.ejecutar.mock.calls[0]![1]).not.toHaveProperty("firmaDataUrl");
    expect(h.ejecutar.mock.calls[0]![1]).not.toHaveProperty("ipCliente");
  });
  it("una aceptación ya confirmada no repite efectos", async () => {
    h.consultar.mockResolvedValue({ aceptada: true });
    expect(await call(firmarConToken, { token: TOKEN, acepto: true })).toMatchObject({
      ya_firmada: true,
    });
    expect(h.ejecutar).not.toHaveBeenCalled();
  });
  it.each(["Enlace vencido", "Enlace revocado", "El acta cambió"])(
    "propaga validación %s",
    async (message) => {
      h.consultar.mockRejectedValue(new Error(message));
      await expect(call(firmarConToken, { token: TOKEN, acepto: true })).rejects.toThrow(message);
      expect(h.ejecutar).not.toHaveBeenCalled();
    },
  );
  it("abrir un enlace ya aceptado no firma", async () => {
    h.consultar.mockResolvedValue({ aceptada: true });
    expect(await call(obtenerActaPorToken, { token: TOKEN })).toMatchObject({ aceptada: true });
    expect(h.ejecutar).not.toHaveBeenCalled();
  });
  it("no reenvía actas fuera de RLS ni sin permiso", async () => {
    for (const visible of [true, false]) {
      const sb = crearSupabaseMock({
        onRpc: () => ({ data: !visible }),
        onQuery: () => ({ data: visible ? { id: ACTA, estado: "pendiente" } : null }),
      });
      await expect(
        call(
          reenviarActa,
          { actaId: ACTA, solicitudId: ACTA },
          { userId: ACTA, supabase: sb.client },
        ),
      ).rejects.toThrow("permiso");
    }
    expect(h.enviar).not.toHaveBeenCalled();
  });
  it("conserva el acta creada cuando el envío falla", async () => {
    const sb = crearSupabaseMock({
      onRpc: () => ({ data: ACTA }),
      onQuery: () => ({
        data: {
          id: ACTA,
          estado: "pendiente",
          tecnico_id: ACTA,
          tecnico_firma_path: "tecnico.png",
        },
      }),
    });
    h.copiar.mockResolvedValue({ ok: true });
    h.enviar.mockRejectedValue(new Error("SMTP no disponible"));
    const result = await call(
      crearYEnviarActa,
      {
        solicitudId: ACTA,
        payload: {
          modo: "acta",
          empleado: ACTA,
          tipo: "entrega",
          observaciones: null,
          items: [
            {
              equipo_id: ACTA,
              direccion: "entrega",
              estado_destino: "disponible",
              estado_fisico: "Bueno",
              accesorios: null,
              nota: null,
            },
          ],
        },
      },
      { userId: ACTA, supabase: sb.client },
    );
    expect(result).toEqual({
      actaId: ACTA,
      enviado: false,
      enProceso: false,
      solicitudId: ACTA,
      error: "SMTP no disponible",
    });
  });
  it("no expone estado de correo de otra acta", async () => {
    const sb = crearSupabaseMock({ onQuery: () => ({ data: null }) });
    await expect(call(estadoCorreoActa, { actaId: ACTA }, { supabase: sb.client })).rejects.toThrow(
      "disponible",
    );
  });
  it.each([
    [60_000, "enviando"],
    [360_000, "incierto"],
  ])(
    "consulta el estado persistido tras recuperar interrupciones (%s ms)",
    async (elapsed, estado) => {
      const sb = crearSupabaseMock({ onQuery: () => ({ data: { id: ACTA } }) });
      h.admin = crearSupabaseMock({
        onQuery: () => ({
          data: {
            id: ACTA,
            estado,
            intentos: 3,
            created_at: new Date(Date.now() - Number(elapsed)).toISOString(),
          },
        }),
      }) as unknown as typeof h.admin;
      expect(await call(estadoCorreoActa, { actaId: ACTA }, { supabase: sb.client })).toMatchObject(
        { estado },
      );
      expect(h.admin.client.rpc).toHaveBeenCalledWith("recuperar_envio_acta_interrumpido", {
        p_acta: ACTA,
      });
    },
  );
  it("descarga el original con Storage del usuario, sin elevar a cliente admin", async () => {
    const sb = crearSupabaseMock({
      onQuery: () => ({ data: { id: ACTA, pdf_path: `${ACTA}/original.pdf` } }),
    });
    const result = await call(urlArchivo, { actaId: ACTA }, { supabase: sb.client });
    expect(result).toEqual({ url: "/api/backend/signed" });
    expect(sb.storageSignedUrl).toHaveBeenCalledWith(`${ACTA}/original.pdf`, 300);
    expect((h.admin.client.storage as { from: unknown }).from).not.toHaveBeenCalled();
  });
  it("ver metadatos no evita una denegación de descarga de Storage", async () => {
    const sb = crearSupabaseMock({
      onQuery: () => ({ data: { id: ACTA, pdf_path: `${ACTA}/original.pdf` } }),
    });
    sb.storageSignedUrl.mockResolvedValue({
      data: { signedUrl: "" },
      error: { message: "Sin permiso de descarga" },
    });
    await expect(call(urlArchivo, { actaId: ACTA }, { supabase: sb.client })).rejects.toThrow(
      "Sin permiso de descarga",
    );
    expect((h.admin.client.storage as { from: unknown }).from).not.toHaveBeenCalled();
  });
});
