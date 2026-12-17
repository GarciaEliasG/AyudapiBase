import { BadgeCheck, Clock3, UserCheck } from "lucide-react";

import type { PerfilMedicoRow } from "@/lib/supabase/database";

import { cn } from "@/lib/utils";

type Verificacion = "invitado" | "pendiente" | "sisa";

function metodoVerificacion(perfil: Pick<PerfilMedicoRow, "estado_verificacion" | "invite_modo"> | null | undefined): Verificacion {
  if (!perfil) {
    return "pendiente";
  }
  const invitado = typeof perfil.invite_modo === "string" && perfil.invite_modo.trim().toLowerCase() === "codigo";
  if (invitado) {
    return "invitado";
  }
  const estado = typeof perfil.estado_verificacion === "string" ? perfil.estado_verificacion.trim().toLowerCase() : "";
  if (estado === "verificado") {
    return "sisa";
  }
  return "pendiente";
}

const CONFIG: Record<Verificacion, { className: string; icon: typeof BadgeCheck; label: string }> = {
  sisa: { className: "bg-emerald-50 text-emerald-700 border-emerald-200", icon: BadgeCheck, label: "Validado por SISA" },
  invitado: { className: "bg-indigo-50 text-indigo-700 border-indigo-200", icon: UserCheck, label: "Validado como invitado" },
  pendiente: { className: "bg-amber-50 text-amber-700 border-amber-200", icon: Clock3, label: "Pendiente de validación" },
};

export function VerificacionMedicoBadge({ className, perfil }: { className?: string; perfil: PerfilMedicoRow | null | undefined }) {
  const metodo = metodoVerificacion(perfil);
  // eslint-disable-next-line security/detect-object-injection -- `metodo` es un literal del union type Verificacion, no input de usuario.
  const { className: estilo, icon: Icono, label } = CONFIG[metodo];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap", estilo, className)}>
      <Icono aria-hidden size={11} />
      {label}
    </span>
  );
}
