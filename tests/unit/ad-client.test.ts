import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDecipheriv } from "node:crypto";
import {
  accesoADDisponible,
  autenticarAD,
  cifrarCampoAD,
  configuracionAD,
} from "@/lib/ad-client.server";

const config = {
  AD_ENABLED: "true",
  AD_API_URL: "https://ad.test/userinfo",
  AD_CIPHER: "AES/CBC/PKCS5Padding",
  AD_AES_KEY: "0123456789abcdef",
  AD_AES_IV: "fedcba9876543210",
};
beforeEach(() => {
  for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Contrato del microservicio AD", () => {
  it("envía el usuario y contraseña cifrados de forma compatible con JCE, sin recortar la contraseña", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ statusProcess: "success", usuario: "RODDY", rol: "admin", grupo: "TI" }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    expect(await autenticarAD("roddy", "  Pássword!  ")).toEqual({
      statusProcess: "success",
      usuario: "roddy",
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(config.AD_API_URL);
    expect(init.redirect).toBe("error");
    const body = JSON.parse(init.body);
    const decode = (value: string) => {
      const decipher = createDecipheriv(
        "aes-128-cbc",
        Buffer.from(config.AD_AES_KEY),
        Buffer.from(config.AD_AES_IV),
      );
      return Buffer.concat([
        decipher.update(
          Buffer.from(
            value.replaceAll("|", "+").replaceAll("_", "/").replaceAll("-", "="),
            "base64",
          ),
        ),
        decipher.final(),
      ]).toString("utf8");
    };
    expect(decode(body.usuario)).toBe("roddy");
    expect(decode(body.password)).toBe("  Pássword!  ");
    expect(init.body).not.toContain("Pássword");
  });
  it("usa el vector AES-CBC conocido del contrato de pruebas", () => {
    // Fixtures calculadas con javax.crypto.Cipher AES/CBC/PKCS5Padding (Java).
    expect(cifrarCampoAD("usuario.prueba", configuracionAD())).toBe("Wo5421dVQKcn13OT9j_T_Q--");
    expect(cifrarCampoAD("  Pássword!  ", configuracionAD())).toBe("oDqF1FTsPr5O33n020CAYQ--");
  });
  it.each([
    { AD_ENABLED: "false" },
    { AD_CIPHER: "AES/ECB/PKCS5Padding" },
    { AD_AES_IV: "short" },
    { AD_AES_KEY: "short" },
    { AD_API_URL: "http://ad.corporativo/userinfo" },
    { AD_API_URL: "https://usuario:secreto@ad.test/userinfo" },
    { AD_API_URL: "https://ad.test/userinfo?key=secret" },
  ])("rechaza configuraciones inseguras o incompatibles: %j", (overrides) => {
    expect(() => configuracionAD({ ...config, ...overrides })).toThrow();
  });
  it("permite HTTP solo para el servicio en loopback", () => {
    expect(
      configuracionAD({ ...config, AD_API_URL: "http://127.0.0.1:8081/userinfo" }).url.hostname,
    ).toBe("127.0.0.1");
  });
  it.each(["http://10.238.56.132:8129/userinfo", "http://10.240.42.243:8127/userinfo"])(
    "permite solo el destino HTTP interno aprobado con activación explícita: %s",
    (AD_API_URL) => {
      expect(() =>
        configuracionAD({ ...config, AD_API_URL, DEPLOYMENT_MODE: "platform" }),
      ).toThrow();
      expect(() =>
        configuracionAD({
          ...config,
          AD_API_URL,
          DEPLOYMENT_MODE: "platform",
          AD_ALLOW_HTTP_FINESA: "true",
        }),
      ).not.toThrow();
    },
  );
  it("rechaza cualquier otro destino HTTP, incluso con la excepción activada", () => {
    const internal = { ...config, AD_API_URL: "http://10.240.42.243:8127/userinfo" };
    expect(() => configuracionAD(internal)).toThrow();
    for (const url of [
      "http://127.0.0.1:8129/userinfo",
      "http://10.240.42.244:8127/userinfo",
      "http://10.240.42.243:8128/userinfo",
      "http://10.238.56.132:8128/userinfo",
      "http://10.238.56.133:8129/userinfo",
      "http://public.test/userinfo",
      "http://10.240.42.243.evil.test:8127/userinfo",
      "http://10.238.56.132:8129/otra-ruta",
      "http://10.238.56.132:8129/userinfo?redirect=evil",
    ]) {
      expect(() =>
        configuracionAD({
          ...internal,
          DEPLOYMENT_MODE: "platform",
          AD_ALLOW_HTTP_FINESA: "true",
          AD_API_URL: url,
        }),
      ).toThrow();
    }
  });
  it("no sigue redirecciones del proveedor", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 302, headers: { Location: "https://other.test/userinfo" } }),
        ),
    );
    await expect(autenticarAD("roddy", "secret")).rejects.toThrow("No fue posible validar");
  });
  it.each([
    { statusProcess: "error", usuario: "roddy" },
    { statusProcess: "success", usuario: "otro" },
    {},
  ])("no acepta identidades incompletas, distintas o fallidas: %j", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body))));
    await expect(autenticarAD("roddy", "secret")).rejects.toThrow("No fue posible validar");
  });
  it("no reintenta credenciales ni expone mensajes del proveedor", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(new Response("private LDAP exception", { status: 500 }));
    vi.stubGlobal("fetch", request);
    await expect(autenticarAD("roddy", "secret")).rejects.toThrow("No fue posible validar");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("rechaza respuestas excesivas", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(" ".repeat(20000))));
    await expect(autenticarAD("roddy", "secret")).rejects.toThrow("No fue posible validar");
  });
  it("no publica claves ni activa el acceso con configuración incompleta", () => {
    vi.stubEnv("AD_AES_KEY", "");
    expect(accesoADDisponible()).toBe(false);
  });
});
