// Piezas de la fiambrería (migración 251): horma de queso, bondiola, jamón… Se pesa entera al abrirla y, al
// terminarla, se pesa lo que se tira (cáscara, puntas). Lógica pura, para probarla sin Supabase.

export type PieceStatus = "abierta" | "terminada" | "anulada";

export interface FiambrePiece {
  id: string;
  branchId: string;
  productId: string;
  initialKg: number;
  unitCost: number;
  openedAt: string;
  status: PieceStatus;
  wasteKg: number | null;
  closedAt: string | null;
  notes: string | null;
}

/** Rendimiento de una pieza terminada: lo vendible sobre lo que pesaba (0,93 = 93 %). */
export function pieceYield(p: Pick<FiambrePiece, "initialKg" | "wasteKg">): number | null {
  if (p.wasteKg === null || p.initialKg <= 0) return null;
  return (p.initialKg - p.wasteKg) / p.initialKg;
}

/** Costo real del kilo que se vende: el costo por kilo dividido el rendimiento (con 93 %, $15.000 → $16.129). */
export function realCostPerKg(costPerKg: number, yieldRatio: number | null): number | null {
  if (yieldRatio === null || yieldRatio <= 0) return null;
  return Math.round(costPerKg / yieldRatio);
}

export interface PieceProductSummary {
  productId: string;
  finished: number;
  open: number;
  initialKg: number;
  wasteKg: number;
  /** Promedio ponderado por peso: (total inicial − total merma) / total inicial. */
  yieldRatio: number | null;
  /** Costo de la última pieza terminada, para el costo real. */
  lastCost: number | null;
  realCostPerKg: number | null;
}

/** Por producto: piezas terminadas y abiertas, merma total y rendimiento promedio (ponderado por kilos). */
export function summarizePieces(pieces: FiambrePiece[]): PieceProductSummary[] {
  const byProduct = new Map<string, PieceProductSummary & { lastClosedAt: string }>();
  for (const p of pieces) {
    if (p.status === "anulada") continue;
    const row = byProduct.get(p.productId) ?? {
      productId: p.productId, finished: 0, open: 0, initialKg: 0, wasteKg: 0, yieldRatio: null, lastCost: null, realCostPerKg: null, lastClosedAt: ""
    };
    if (p.status === "abierta") row.open += 1;
    else {
      row.finished += 1;
      row.initialKg += p.initialKg;
      row.wasteKg += p.wasteKg ?? 0;
      if ((p.closedAt ?? "") >= row.lastClosedAt) {
        row.lastClosedAt = p.closedAt ?? "";
        row.lastCost = p.unitCost;
      }
    }
    byProduct.set(p.productId, row);
  }
  return [...byProduct.values()]
    .map((row) => {
      const { productId, finished, open, initialKg, wasteKg, lastCost } = row;
      const r = { productId, finished, open, initialKg, wasteKg, lastCost };
      const yieldRatio = r.initialKg > 0 ? (r.initialKg - r.wasteKg) / r.initialKg : null;
      return {
        ...r,
        initialKg: Math.round(r.initialKg * 1000) / 1000,
        wasteKg: Math.round(r.wasteKg * 1000) / 1000,
        yieldRatio,
        realCostPerKg: r.lastCost !== null ? realCostPerKg(r.lastCost, yieldRatio) : null
      };
    })
    .sort((a, b) => (a.yieldRatio ?? 2) - (b.yieldRatio ?? 2));
}
