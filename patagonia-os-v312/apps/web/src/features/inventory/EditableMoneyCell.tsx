import { useEffect, useRef, useState } from "react";
import { amountInputText } from "../../lib/money";

export function EditableMoneyCell({ value, label, title, save, read }: {
  value: number; label: string; title: string;
  save: (value: number) => Promise<void>;
  read: (raw: string) => number;
}) {
  const [draft, setDraft] = useState(amountInputText(value));
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const cancelled = useRef(false);
  const failed = useRef(false);
  const confirmed = useRef(value);
  useEffect(() => {
    if (!pending.current) {
      confirmed.current = value;
      setDraft(amountInputText(value));
    }
  }, [value]);

  async function commit(raw: string) {
    if (pending.current || cancelled.current) return;
    setError("");
    try {
      const next = read(raw);
      if (next === confirmed.current && !failed.current) return;
      pending.current = true;
      setStatus("Guardando…");
      await save(next);
      confirmed.current = next;
      failed.current = false;
      setDraft(amountInputText(next));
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
      aria-label={label} title={title}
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
