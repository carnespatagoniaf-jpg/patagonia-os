/**
 * Etapa 4 del despiece (2026-12-06): "¿Dónde está la carne?". Lógica pura, sin Supabase.
 *
 * De cada corte, en el período: lo que entró (del despiece y de otros lados), lo que se vendió, lo que se tiró y lo
 * que faltó al contar. "Faltó" sale de los ajustes de stock (conteos y correcciones a mano): ajustes negativos menos
 * positivos. Hasta un 2 % de lo que entró es normal (la carne se seca en la cámara); más que eso es plata que se va.
 * Un corte con stock negativo es otra señal: se vende más de lo que entra, casi siempre porque lo cobran con el
 * nombre de otro corte o porque entró sin cargar.
 */

export interface CutFlowRow {
  productId: string;
  name: string;
  unit: string;
  price: number;
  /** null si el usuario no ve costos (solo dueño y administrador). */
  cost: number | null;
  stock: number;
  carcass: number;
  otherIn: number;
  sold: number;
  wasted: number;
  otherOut: number;
  missing: number;
  extra: number;
  lastCount: string | null;
}

export interface CutFlowSummaryRow extends CutFlowRow {
  entered: number;
  /** Faltante neto en kilos (positivo = faltó, negativo = sobró). */
  net: number;
  /** Faltante neto a costo; null si no ve costos. */
  netValue: number | null;
  /** El sistema da negativo: se vende más de lo que entra. */
  negative: boolean;
}

export type ControlVerdict = "sin-contar" | "normal" | "alto" | "sobra";

export interface ControlSummary {
  rows: CutFlowSummaryRow[];
  entered: number;
  sold: number;
  wasted: number;
  /** Faltante neto en kilos, de todos los cortes. */
  net: number;
  netValue: number | null;
  /** Faltante sobre lo que entró, en %. */
  netPct: number;
  counted: number;
  verdict: ControlVerdict;
  /** Los cortes donde más falta (por plata si la ve, si no por kilos), hasta 3. */
  worst: CutFlowSummaryRow[];
  negatives: CutFlowSummaryRow[];
}

/** Lo que se seca la carne en la cámara: hasta acá el faltante es normal. */
export const NORMAL_SHRINK_PCT = 2;

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r1 = (n: number) => Math.round(n * 10) / 10;

export function summarizeControl(rows: CutFlowRow[]): ControlSummary {
  const out: CutFlowSummaryRow[] = rows.map((r) => {
    const net = r3(r.missing - r.extra);
    return {
      ...r,
      entered: r3(r.carcass + r.otherIn),
      net,
      netValue: r.cost === null ? null : Math.round(net * r.cost),
      negative: r.stock < -0.05
    };
  });
  const sum = (f: (r: CutFlowSummaryRow) => number) => r3(out.reduce((s, r) => s + f(r), 0));
  const entered = sum((r) => r.entered);
  const net = sum((r) => r.net);
  const seesCost = out.length > 0 && out.every((r) => r.cost !== null);
  const netValue = seesCost ? out.reduce((s, r) => s + (r.netValue ?? 0), 0) : null;
  const counted = out.filter((r) => r.missing > 0 || r.extra > 0).length;
  const netPct = entered > 0 ? r1((net / entered) * 100) : 0;
  const verdict: ControlVerdict =
    counted === 0 ? "sin-contar" : net < 0 ? "sobra" : netPct <= NORMAL_SHRINK_PCT ? "normal" : "alto";
  const worst = out
    .filter((r) => r.net > 0)
    .sort((a, b) => (seesCost ? (b.netValue ?? 0) - (a.netValue ?? 0) : b.net - a.net))
    .slice(0, 3);
  return {
    rows: out,
    entered,
    sold: sum((r) => r.sold),
    wasted: sum((r) => r.wasted),
    net,
    netValue,
    netPct,
    counted,
    verdict,
    worst,
    negatives: out.filter((r) => r.negative)
  };
}

/**
 * Lo que dio el conteo de la heladera: por cada corte contado, contado − sistema. Los vacíos no se cuentan (no es
 * lo mismo "no lo conté" que "hay 0"). `parse` convierte lo escrito ("3,5") a número o null.
 */
export function countResult(rows: CutFlowRow[], counts: Record<string, string>, parse: (s: string) => number | null) {
  const items: { productId: string; counted: number; diff: number; value: number | null }[] = [];
  for (const r of rows) {
    const raw = (counts[r.productId] ?? "").trim();
    if (!raw) continue;
    const counted = parse(raw);
    if (counted === null || counted < 0) continue;
    const diff = r3(counted - r.stock);
    items.push({ productId: r.productId, counted: r3(counted), diff, value: r.cost === null ? null : Math.round(diff * r.cost) });
  }
  const missingKg = r3(items.reduce((s, i) => s + Math.min(0, i.diff), 0) * -1);
  const extraKg = r3(items.reduce((s, i) => s + Math.max(0, i.diff), 0));
  const value = items.every((i) => i.value !== null) ? items.reduce((s, i) => s + (i.value ?? 0), 0) : null;
  return { items, missingKg, extraKg, value };
}
