/** Reject large collections before constructing per-element validation errors. */
export function limitArray(value: unknown, max: number, label: string) {
  if (Array.isArray(value) && value.length > max)
    throw new Error(`${label}: se permiten como máximo ${max} elementos.`);
}
