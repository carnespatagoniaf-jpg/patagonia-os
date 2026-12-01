import { useEffect, useState } from "react";
import { goToPage } from "../../lib/navigate";
import { REC_PREFILL_KEY } from "../frigorifico/frigo-logic";
import { listChargeItemsForCharges } from "../customers/customers-service";
import { recPrefillFromCharge } from "./rec-from-charge";
import { getRecSettings } from "./rec-service";

// Una consulta por carga de pantalla, no una por fila (igual que useRemitoREnabled).
let recCheck: Promise<boolean> | null = null;

/** Clientes muestra "Remito cárnico" solo si la empresa tiene el Remito Electrónico Cárnico activo en Facturas. */
export function useRecEnabled(planOk: boolean): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!planOk) return;
    recCheck ??= getRecSettings()
      .then((s) => Boolean(s?.enabled))
      .catch(() => false);
    let cancelled = false;
    void recCheck.then((ok) => {
      if (!cancelled) setEnabled(ok);
    });
    return () => {
      cancelled = true;
      recCheck = null;
    };
  }, [planOk]);
  return enabled;
}

/** Abre Facturas → Remito electrónico cárnico con el cliente y los productos de esta venta ya cargados. */
export function RecFromChargeButton({ charge }: { charge: { id: string; customerId: string; customerName: string; date: string; detail: string } }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function open() {
    setBusy(true);
    setMessage("");
    try {
      const items = await listChargeItemsForCharges([charge.id]);
      const prefill = recPrefillFromCharge(charge, items.map((i) => ({ productId: i.productId, name: i.name, quantity: i.quantity, unit: i.unit })));
      if (!prefill) {
        setMessage("Esta venta no tiene productos: hacé el remito a mano en Facturas.");
        return;
      }
      sessionStorage.setItem(REC_PREFILL_KEY, JSON.stringify(prefill));
      goToPage("invoicing");
    } catch {
      setMessage("No se pudo armar el remito: probá de nuevo o cargalo en Facturas.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="secondary" disabled={busy} onClick={() => void open()} title="Remito Electrónico Cárnico de ARCA con esta venta">
        {busy ? "…" : "Remito cárnico"}
      </button>
      {message && <span className="muted" style={{ fontSize: 12 }}>{message}</span>}
    </>
  );
}
