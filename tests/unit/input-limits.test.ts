import { describe, expect, it } from "vitest";
import { z } from "zod";
import { limitArray } from "@/lib/input-limits";
describe("límites de colecciones", () => {
  it("rechaza longitud antes de leer elementos", () => {
    const array = new Array(13);
    Object.defineProperty(array, "0", {
      get() {
        throw new Error("No debe visitar elementos");
      },
    });
    expect(() => limitArray(array, 12, "Permisos")).toThrow(/máximo 12/);
  });
  it("Zod actualizado no produce un error por cada elemento excedente", () => {
    const result = z
      .array(z.string())
      .max(2)
      .safeParse(Array.from({ length: 1000 }, () => ({})));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.length).toBeLessThan(5);
  });
});
