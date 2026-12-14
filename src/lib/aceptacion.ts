export const DECLARACION_ACEPTACION =
  "He revisado el acta y acepto su contenido. Al confirmar, registro mi aceptación como firma del acta.";

export const ERROR_CORREO_CORPORATIVO =
  "Configure un correo corporativo @finesa.com.co en la ficha del empleado antes de crear el acta.";

export function correoCorporativoValido(email?: string | null): boolean {
  const value = email?.trim() ?? "";
  return (
    value.length <= 254 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@finesa\.com\.co$/i.test(value)
  );
}
