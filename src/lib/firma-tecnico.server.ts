export async function copiarFirmaTecnico(
  supabaseAdmin: (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"],
  acta: { id: string; tecnico_firma_path: string | null },
  userId: string,
) {
  if (acta.tecnico_firma_path) return { ok: true };
  const { data: p, error: profileError } = await supabaseAdmin
    .from("profiles")
    .select("firma_path")
    .eq("id", userId)
    .maybeSingle();
  if (profileError) throw new Error(profileError.message);
  if (!p?.firma_path) return { ok: false };
  const dest = `${acta.id}/tecnico-${crypto.randomUUID()}.png`;
  const storage = supabaseAdmin.storage.from("actas");
  const { error } = await storage.copy(p.firma_path, dest);
  if (error) throw new Error("No se pudo copiar la firma del técnico: " + error.message);
  const updated = await supabaseAdmin
    .from("actas")
    .update({ tecnico_firma_path: dest })
    .eq("id", acta.id)
    .eq("estado", "pendiente")
    .is("tecnico_firma_path", null)
    .select("id")
    .single();
  if (updated.error || !updated.data) {
    const current = await supabaseAdmin
      .from("actas")
      .select("tecnico_firma_path")
      .eq("id", acta.id)
      .maybeSingle();
    // Una respuesta perdida puede ocultar un UPDATE ya confirmado.
    if (current.error) throw new Error(updated.error?.message || current.error.message);
    if (current.data?.tecnico_firma_path === dest) return { ok: true };
    // Si la respuesta falló y aún no hay referencia, el UPDATE puede seguir en curso.
    // Conservar la copia evita borrar la firma que esa transacción podría confirmar.
    if (updated.error && !current.data?.tecnico_firma_path) throw new Error(updated.error.message);
    const cleanup = await storage.remove([dest]);
    if (cleanup.error)
      console.error("No se pudo limpiar una copia técnica sin referencia:", cleanup.error.message);
    if (current.data?.tecnico_firma_path) return { ok: true };
    throw new Error(
      updated.error?.message || "El acta cambió antes de adjuntar la firma del técnico.",
    );
  }
  return { ok: true };
}
