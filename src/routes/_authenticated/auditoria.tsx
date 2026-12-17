import { createFileRoute } from "@tanstack/react-router";
import { useMe } from "@/lib/me";
import { AuditoriaPanel } from "@/components/AuditoriaPanel";

export const Route = createFileRoute("/_authenticated/auditoria")({
  head: () => ({
    meta: [
      { title: "Auditoría — Finesa" },
      { name: "description", content: "Registro de auditoría del sistema." },
    ],
  }),
  component: Auditoria,
});

function Auditoria() {
  const { data: me } = useMe();
  if (!me?.isSuperAdmin)
    return (
      <p className="text-muted-foreground">La auditoría es exclusiva del superadministrador.</p>
    );
  return <AuditoriaPanel />;
}
