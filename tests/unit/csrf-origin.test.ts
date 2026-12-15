import { afterEach, describe, expect, it, vi } from "vitest";
vi.unmock("@tanstack/react-start");
import { isCsrfRequestAllowed } from "@tanstack/start-client-core";
import { allowedCsrfOrigin } from "@/lib/csrf-origin";

function allowed(headers: HeadersInit, url = "http://app:3000/_server/action") {
  return isCsrfRequestAllowed({ origin: allowedCsrfOrigin }, {
    request: new Request(url, { method: "POST", headers }),
  } as Parameters<typeof isCsrfRequestAllowed>[1]);
}

afterEach(() => vi.unstubAllEnvs());
describe("CSRF detrás del proxy HTTPS", () => {
  it("acepta el origen HTTPS configurado cuando Fetch Metadata no está disponible", async () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    vi.stubEnv("APP_ORIGIN", "https://inventario.finesa.local");
    expect(await allowed({ origin: "https://inventario.finesa.local" })).toBe(true);
    expect(await allowed({ referer: "https://inventario.finesa.local/actas/nueva" })).toBe(true);
  });
  it("no permite el origen interno, otro dominio ni cabeceras reenviadas elegidas por el cliente", async () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    vi.stubEnv("APP_ORIGIN", "https://inventario.finesa.local");
    for (const origin of ["http://app:3000", "null", "https://inventario.finesa.local.ejemplo"])
      expect(
        await allowed({
          origin,
          "x-forwarded-host": "inventario.finesa.local",
          "x-forwarded-proto": "https",
        }),
      ).toBe(false);
    expect(await allowed({ referer: "https://inventario.finesa.local.ejemplo/" })).toBe(false);
    expect(await allowed({})).toBe(false);
    expect(
      await allowed({ origin: "https://inventario.finesa.local", "sec-fetch-site": "cross-site" }),
    ).toBe(false);
  });
  it("mantiene la comprobación exacta del origen local en desarrollo", async () => {
    vi.stubEnv("DEPLOYMENT_MODE", "local");
    expect(
      await allowed({ origin: "http://localhost:8080" }, "http://localhost:8080/_server/action"),
    ).toBe(true);
    expect(
      await allowed({ origin: "http://localhost:8081" }, "http://localhost:8080/_server/action"),
    ).toBe(false);
  });
});
