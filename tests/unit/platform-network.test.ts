import { afterEach, describe, expect, it, vi } from "vitest";
import { observedClientIp } from "@/lib/request-origin.server";
import { restrictInternalNetwork } from "@/lib/network-access.server";
import { transporteADSeguro } from "@/lib/ad-transport.server";
import { signatureOrigin } from "@/lib/signature-origin.server";

const corporate =
  "172.18.150.0/23,172.18.126.0/23,10.10.70.0/24,10.10.40.0/24,10.10.60.0/24,10.10.50.0/24";

const request = (peer: string, forwarded?: string, path = "/") =>
  Object.assign(
    new Request(`http://inventario.test${path}`, {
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
  it.each([
    "172.18.151.254",
    "172.18.127.254",
    "10.10.70.254",
    "10.10.40.254",
    "10.10.60.254",
    "10.10.50.254",
  ])("acepta las seis redes a través del proxy sin perder la IP de auditoría: %s", (ip) => {
    vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
    for (const forwarded of [ip, `::ffff:${ip}`]) {
      const req = request("172.29.248.2", forwarded, "/firmar/enlace-personal");
      expect(observedClientIp(req)).toBe(forwarded);
      expect(restrictInternalNetwork(req, corporate)).toBeUndefined();
    }
  });
  it.each([
    "/",
    "/panel",
    "/usuarios",
    "/firmar/enlace-personal",
    "/_server/aceptar-acta",
    "/auth/v1/token",
    "/rest/v1/actas",
    "/storage/v1/object/sign/documentos/acta.pdf",
    "/realtime/v1/websocket",
    "/assets/app.js",
  ])("la política no tiene excepciones por ruta ni acepta IPs alternativas: %s", (path) => {
    vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
    const req = request("172.29.248.2", "203.0.113.25", path);
    req.headers.set("x-real-ip", "172.18.150.25");
    req.headers.set("cf-connecting-ip", "10.10.70.25");
    req.headers.set("forwarded", "for=172.18.126.25");
    expect(observedClientIp(req)).toBe("203.0.113.25");
    expect(restrictInternalNetwork(req, corporate)?.status).toBe(403);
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
  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1"])(
    "en Plataforma loopback directo solo puede comprobar salud: %s",
    (ip) => {
      vi.stubEnv("DEPLOYMENT_MODE", "platform");
      vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
      for (const path of ["/health/live", "/health/ready"]) {
        expect(restrictInternalNetwork(request(ip, undefined, path), corporate)).toBeUndefined();
      }
      for (const path of ["/", "/panel", "/firmar/enlace-personal", "/health/live/extra"]) {
        expect(restrictInternalNetwork(request(ip, undefined, path), corporate)?.status).toBe(403);
      }
    },
  );
  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1"])(
    "el proxy no puede presentar un cliente loopback como una red autorizada: %s",
    (ip) => {
      vi.stubEnv("DEPLOYMENT_MODE", "platform");
      vi.stubEnv("TRUSTED_PROXY_IPS", "172.29.248.2");
      for (const path of ["/health/live", "/health/ready", "/firmar/enlace-personal"]) {
        expect(restrictInternalNetwork(request("172.29.248.2", ip, path), corporate)?.status).toBe(
          403,
        );
      }
    },
  );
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
