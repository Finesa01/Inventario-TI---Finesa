import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { usuarioADSchema } from "./ad-client.server";

const execFileAsync = promisify(execFile);

const identidadSchema = z.object({
  usuarioAD: usuarioADSchema,
  nombre: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  activo: z.literal(true),
});

const consulta = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Import-Module ActiveDirectory -ErrorAction Stop
$usuario = [Environment]::GetEnvironmentVariable('FINESA_AD_LOOKUP_USERNAME', 'Process')
$ad = Get-ADUser -Identity $usuario -Properties DisplayName,mail,Enabled -ErrorAction Stop
[pscustomobject]@{
  usuarioAD = $ad.SamAccountName
  nombre = $ad.DisplayName
  email = $ad.mail
  activo = [bool]$ad.Enabled
} | ConvertTo-Json -Compress
`;

/** Consulta el directorio con la identidad del proceso servidor, sin solicitar otra contraseña. */
export async function obtenerIdentidadAD(usuarioRaw: string) {
  const usuario = usuarioADSchema.parse(usuarioRaw);
  try {
    if (process.env.AD_DIRECTORY_PROVIDER === "ldaps") {
      const { obtenerIdentidadLdaps } = await import("./ad-ldaps.server");
      return identidadSchema.parse(await obtenerIdentidadLdaps(usuario));
    }
    if (process.env.AD_DIRECTORY_PROVIDER && process.env.AD_DIRECTORY_PROVIDER !== "powershell")
      throw new Error("Proveedor de directorio no válido");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", consulta],
      {
        env: { ...process.env, FINESA_AD_LOOKUP_USERNAME: usuario },
        timeout: 12_000,
        maxBuffer: 16_384,
        windowsHide: true,
      },
    );
    const identidad = identidadSchema.parse(JSON.parse(stdout));
    if (identidad.usuarioAD !== usuario || identidad.email.endsWith("@empleados.finesa.local"))
      throw new Error("Identidad AD inválida");
    return identidad;
  } catch {
    // No exponer errores de LDAP ni datos parciales del directorio al navegador.
    throw new Error(
      "No se pudo consultar ese usuario en AD. Verifique que exista, esté activo y tenga nombre y correo corporativo.",
    );
  }
}
