// Reportes de cadena (Supermercado, etapa 7, migración 258): por sucursal, rotación de productos y mercadería quieta.

export interface ChainBranch {
  branchId: string;
  name: string;
  sales: number;
  tickets: number;
  avgTicket: number;
  returns: number;
  cost: number;
  margin: number;
}

export interface ChainProduct {
  productId: string;
  code: string;
  name: string;
  unit: string;
  sold: number;
  amount: number;
  stock: number;
  daysOfStock: number | null;
  lastSale: string | null;
}

export interface StaleProduct {
  productId: string;
  code: string;
  name: string;
  unit: string;
  stock: number;
  value: number;
  lastSale: string | null;
}

export interface ChainReport {
  days: number;
  branches: ChainBranch[];
  products: ChainProduct[];
  stale: StaleProduct[];
}

type Raw = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function mapChainReport(raw: Raw): ChainReport {
  return {
    days: n(raw.days),
    branches: ((raw.branches ?? []) as Raw[]).map((b) => ({
      branchId: String(b.branch_id), name: String(b.name), sales: n(b.sales), tickets: n(b.tickets), avgTicket: n(b.avg_ticket),
      returns: n(b.returns), cost: n(b.cost), margin: n(b.margin)
    })),
    products: ((raw.products ?? []) as Raw[]).map((p) => ({
      productId: String(p.product_id), code: String(p.code ?? ""), name: String(p.name), unit: String(p.unit ?? "unit"), sold: n(p.sold),
      amount: n(p.amount), stock: n(p.stock), daysOfStock: p.days_of_stock === null || p.days_of_stock === undefined ? null : n(p.days_of_stock), lastSale: s(p.last_sale)
    })),
    stale: ((raw.stale ?? []) as Raw[]).map((p) => ({
      productId: String(p.product_id), code: String(p.code ?? ""), name: String(p.name), unit: String(p.unit ?? "unit"), stock: n(p.stock),
      value: n(p.value), lastSale: s(p.last_sale)
    }))
  };
}

/** Participación de cada sucursal en las ventas y margen sobre venta (%). */
export function branchShares(branches: ChainBranch[]): Array<ChainBranch & { share: number; marginPct: number }> {
  const total = branches.reduce((t, b) => t + Math.max(b.sales, 0), 0);
  return branches
    .map((b) => ({ ...b, share: total > 0 ? (Math.max(b.sales, 0) / total) * 100 : 0, marginPct: b.sales > 0 ? (b.margin / b.sales) * 100 : 0 }))
    .sort((a, b) => b.sales - a.sales);
}

/** Productos con poco stock para lo que se vende (se acaban antes de `days` días). */
export const runningOut = (products: ChainProduct[], days = 7) => products.filter((p) => p.daysOfStock !== null && p.daysOfStock < days).sort((a, b) => (a.daysOfStock ?? 0) - (b.daysOfStock ?? 0));
