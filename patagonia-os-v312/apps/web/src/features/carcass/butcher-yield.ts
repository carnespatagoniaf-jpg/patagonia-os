import type { ButcherYieldRow } from "./carcass-service";

// Rinde por carnicero (migración 293). Lógica pura, sin Supabase.

export interface ButcherYield {
  employeeId: string | null;
  name: string;
  batches: number;
  totalKg: number;
  /** Carne con precio de venta sobre los kilos que entraron (%). */
  usablePct: number;
  /** Lo que no aparece ni como corte ni como hueso o grasa pesados (%). */
  lossPct: number;
}

/** Filas de un tipo de animal, de mejor a peor rinde. Sin carnicero cargado queda al final como "Sin cargar". */
export function butcherYields(rows: ButcherYieldRow[], isType: (animalType: string) => boolean): ButcherYield[] {
  const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);
  return rows
    .filter((r) => isType(r.animalType) && r.totalKg > 0)
    .map((r) => ({
      employeeId: r.employeeId,
      name: r.employeeId ? r.name ?? "Empleado" : "Sin cargar quién",
      batches: r.batches,
      totalKg: r.totalKg,
      usablePct: pct(r.usableKg, r.totalKg),
      lossPct: Math.max(0, pct(r.totalKg - r.cutsKg, r.totalKg))
    }))
    .sort((a, b) => (a.employeeId === null ? 1 : b.employeeId === null ? -1 : b.usablePct - a.usablePct));
}
