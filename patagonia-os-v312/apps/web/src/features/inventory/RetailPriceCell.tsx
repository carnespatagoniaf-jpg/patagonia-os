import { useEffect, useRef, useState } from "react";
import { amountInputText } from "../../lib/money";
import { readRetailPrice } from "./retail-price";

export function RetailPriceCell({ price, name, save }: { price: number; name: string; save: (price: number) => Promise<void> }) {
  const [draft, setDraft] = useState(amountInputText(price));
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const cancelled = useRef(false);
  const failed = useRef(false);
  const confirmed = useRef(price);
  useEffect(() => {
    if (!pending.current) {
      confirmed.current = price;
      setDraft(amountInputText(price));
    }
  }, [price]);

  async function commit(raw: string) {
    if (pending.current || cancelled.current) return;
    setError("");
    try {
      const value = readRetailPrice(raw);
      if (value === confirmed.current && !failed.current) return;
      pending.current = true;
      setStatus("Guardando…");
      await save(value);
      confirmed.current = value;
      failed.current = false;
      setDraft(amountInputText(value));
      setStatus("Guardado");
    } catch (err) {
      failed.current = true;
      setStatus("");
      setError(err instanceof Error ? err.message : "No se pudo guardar. Reintentá.");
    } finally {
      pending.current = false;
    }
  }

  return <>
    <input type="text" inputMode="decimal" style={{ width: 110, textAlign: "right" }}
      aria-label={`Precio general de ${name}`} title="Precio minorista general. Enter guarda; Escape cancela."
      value={draft} disabled={status === "Guardando…"} aria-invalid={Boolean(error)}
      onFocus={() => { cancelled.current = false; }}
      onChange={(e) => { setDraft(e.target.value); setStatus(""); setError(""); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === "Escape") {
          e.preventDefault();
          cancelled.current = true;
          failed.current = false;
          setDraft(amountInputText(confirmed.current)); setError(""); setStatus("");
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => { void commit(e.currentTarget.value); }} />
    {status && <span className="cell-sub" role="status">{status}</span>}
    {error && <span className="cell-sub" role="alert">{error} <button className="link-button" onClick={() => { void commit(draft); }}>Reintentar</button></span>}
  </>;
}
