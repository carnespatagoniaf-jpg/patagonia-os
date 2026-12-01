/** Cuentas del Inicio del Sistema de Reparto (migración 246). Puro: se testea en reparto-home.test.ts. */

interface TruckSales {
  sales: { count: number; total: number; paid: number };
}

export function repartoHomeSummary(
  trucks: (TruckSales | null)[],
  customers: { id: string; name: string; balance: number }[],
  top = 5
): { sold: number; paid: number; onAccount: number; owed: number; debtorCount: number; topDebtors: { id: string; name: string; balance: number }[] } {
  const known = trucks.filter((t): t is TruckSales => t !== null);
  const sold = known.reduce((s, t) => s + t.sales.total, 0);
  const paid = known.reduce((s, t) => s + t.sales.paid, 0);
  // Un saldo a favor (negativo) no resta de lo que deben los demás.
  const debtors = customers.filter((c) => c.balance > 0.5).sort((a, b) => b.balance - a.balance);
  return {
    sold,
    paid,
    onAccount: Math.max(sold - paid, 0),
    owed: debtors.reduce((s, c) => s + c.balance, 0),
    debtorCount: debtors.length,
    topDebtors: debtors.slice(0, top)
  };
}
