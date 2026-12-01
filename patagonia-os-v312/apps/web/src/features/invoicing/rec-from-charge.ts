// Remito Electrónico Cárnico desde una venta de Clientes (pedido de Della Finca, 2026-12-01: "remito fiscal
// desde Planta, módulo Clientes"). Arma lo mismo que el Frigorífico: Facturas abre el REC ya cargado con el
// cliente y un renglón por producto; el código de ARCA de cada producto lo completa Facturas con el que ya
// se usó antes para ese producto. Puro, sin Supabase (ver rec-from-charge.test.ts).
import type { RecPrefill } from "../frigorifico/frigo-logic";

export interface RecChargeLine {
  productId?: string | null;
  name: string;
  quantity: number;
  unit?: string;
}

const qtyText = (n: number) => String(Math.round(n * 1000) / 1000);

export function recPrefillFromCharge(
  charge: { customerId: string; customerName: string; date: string; detail: string },
  lines: RecChargeLine[]
): RecPrefill | null {
  // Productos iguales en varios renglones van juntos: ARCA pide kilos por producto y tropa.
  const byKey = new Map<string, RecChargeLine>();
  for (const l of lines) {
    if (!(l.quantity > 0)) continue;
    const key = l.productId || `n:${l.name}`;
    const prev = byKey.get(key);
    byKey.set(key, prev ? { ...prev, quantity: prev.quantity + l.quantity } : { ...l });
  }
  if (byKey.size === 0) return null;
  return {
    customerId: charge.customerId,
    receptorName: charge.customerName,
    notes: `Venta del ${charge.date.split("-").reverse().join("/")}${charge.detail ? ` · ${charge.detail}` : ""}`,
    items: [...byKey.values()].map((l) => {
      const byWeight = !l.unit || l.unit === "kg";
      return {
        productId: l.productId ?? undefined,
        productName: l.name,
        tropa: "",
        kilos: byWeight ? qtyText(l.quantity) : "",
        unidades: byWeight ? "" : qtyText(l.quantity)
      };
    })
  };
}
