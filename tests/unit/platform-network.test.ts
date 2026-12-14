import { afterEach, describe, expect, it, vi } from "vitest";
import { observedClientIp } from "@/lib/request-origin.server";
import { restrictInternalNetwork } from "@/lib/network-access.server";
import { transporteADSeguro } from "@/lib/ad-transport.server";
import { signatureOrigin } from "@/lib/signature-origin.server";

const request = (peer: string, forwarded?: string) =>
  Object.assign(
    new Request("http://inventario.test/", {
      headers: {
        origin: "https://inventario.test",
        "x-forwarded-proto": "https",
        ...(forwarded ? { "x-forwarded-for": forwarded } : {}),
      },
    }),
    { runtime: { node: { req: { socket: { remoteAddress: peer } } } } },
  );
afterEach(() => vi.unstubAllEnvs());

describe("despliegue detrás de Nginx", () => {
  it("acepta únicamente el proxy indicado y conserva la IP del cliente", () => {
    vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
    const req = request("::ffff:172.29.248.2", "172.18.150.20");
    expect(observedClientIp(req)).toBe("172.18.150.20");
    expect(restrictInternalNetwork(req, "172.18.150.0/23")).toBeUndefined();
  });
  it.each([undefined, "172.18.150.20, 8.8.8.8", "invalid", "203.0.113.5"])(
    "rechaza origen sin autorizar a través del proxy: %s",
    (ip) => {
      vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
      expect(restrictInternalNetwork(request("172.29.248.2", ip), "172.18.150.0/23")?.status).toBe(
        403,
      );
    },
  );
  it("no confía en otro contenedor ni en un CIDR como proxy", () => {
    vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
    expect(observedClientIp(request("172.29.248.3", "172.18.150.20"))).toBe("172.29.248.3");
    vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.0/29");
    expect(observedClientIp(request("172.29.248.2", "172.18.150.20"))).toBe("172.29.248.2");
  });
  it("AD exige proxy confiable, HTTPS y origen exacto", () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    vi.stubEnv("APP_ORIGIN", "https://inventario.test");
    vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
    expect(transporteADSeguro(request("172.29.248.2", "172.18.150.20"))).toBe(true);
    expect(transporteADSeguro(request("172.18.150.20", "172.18.150.20"))).toBe(false);
    vi.stubEnv("APP_ORIGIN", "https://otro.test");
    expect(transporteADSeguro(request("172.29.248.2", "172.18.150.20"))).toBe(false);
  });
  it("los enlaces usan el origen HTTPS estable, no las interfaces del contenedor", () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    vi.stubEnv("LOCAL_ONLY", "true");
    vi.stubEnv("APP_ORIGIN", "https://172.18.150.40");
    vi.stubEnv("PUBLIC_SIGNATURE_ORIGIN", "https://172.18.150.40");
    expect(signatureOrigin()).toBe("https://172.18.150.40");
    vi.stubEnv("PUBLIC_SIGNATURE_ORIGIN", "http://172.18.150.40");
    expect(signatureOrigin).toThrow();
  });
});
