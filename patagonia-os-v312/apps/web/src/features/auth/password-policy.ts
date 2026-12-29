import type { UserProfile } from "./AuthProvider";

// Regla de los recorridos normales de la aplicación. Supabase Auth sigue
// aceptando cambios directos fuera de esta interfaz (limitación acordada).
export function mayManageOwnPassword(role: UserProfile["role"] | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export const STAFF_PASSWORD_HELP = "Pedile una contraseña nueva al dueño o a un administrador de tu empresa.";
