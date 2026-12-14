import { describe, expect, it, vi, afterEach } from "vitest";
import { ldapsIdentity, ldapsConfig, obtenerIdentidadLdaps } from "@/lib/ad-ldaps.server";

const bind = vi.fn();
const search = vi.fn();
const unbind = vi.fn();
vi.mock("node:fs", () => ({ readFileSync: () => Buffer.from("corporate-ca") }));
vi.mock("ldapts", async (original) => ({
  ...(await original<typeof import("ldapts")>()),
  Client: class {
    bind = bind;
    search = search;
    unbind = unbind;
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
const row = {
  sAMAccountName: "JDOE",
  displayName: "Jane Doe",
  mail: "jdoe@finesa.com.co",
  userAccountControl: "512",
};
const env = {
  AD_LDAP_URL: "ldaps://dc.finesa.test:636",
  AD_LDAP_BASE_DN: "DC=finesa,DC=local",
  AD_LDAP_BIND_DN: "CN=readonly,DC=finesa,DC=local",
  AD_LDAP_PASSWORD: "test-only",
  AD_LDAP_CA_FILE: "/test/ca.pem",
};
describe("consulta LDAPS", () => {
  it("conserva usuario, nombre y correo del directorio", () => {
    expect(ldapsIdentity("jdoe", [row])).toEqual({
      usuarioAD: "jdoe",
      nombre: "Jane Doe",
      email: row.mail,
      activo: true,
    });
  });
  it.each([
    { rows: [] },
    { rows: [row, row] },
    { rows: [{ ...row, userAccountControl: "514" }] },
    { rows: [{ ...row, sAMAccountName: "other" }] },
    { rows: [{ ...row, mail: undefined }] },
  ])("rechaza identidades ausentes, ambiguas, deshabilitadas o incompletas", ({ rows }) => {
    expect(() => ldapsIdentity("jdoe", rows)).toThrow();
  });
  it("no permite LDAP sin TLS ni credenciales en la URL", () => {
    expect(() => ldapsConfig({ ...env, AD_LDAP_URL: "ldap://dc.test" })).toThrow();
    expect(() => ldapsConfig({ ...env, AD_LDAP_URL: "ldaps://u:p@dc.test" })).toThrow();
    expect(() => ldapsConfig({ ...env, AD_LDAP_CA_FILE: "" })).toThrow();
  });
  it("cierra la sesión LDAP también si falla la búsqueda", async () => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    bind.mockResolvedValue(undefined);
    search.mockRejectedValue(new Error("timeout"));
    unbind.mockResolvedValue(undefined);
    await expect(obtenerIdentidadLdaps("jdoe")).rejects.toThrow("timeout");
    expect(unbind).toHaveBeenCalledOnce();
  });
});
