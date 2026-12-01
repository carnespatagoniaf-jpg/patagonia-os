import type { RemitoXDraft } from "./remito-x";
import { remitoXError } from "./remito-x";

/** "Remito X" en la Caja del súper: detalle de la compra con el cliente, no válido como factura. */
export function RemitoXFields({ draft, disabled, onChange }: { draft: RemitoXDraft; disabled: boolean; onChange: (d: RemitoXDraft) => void }) {
  const error = remitoXError(draft);
  return (
    <div style={{ display: "grid", gap: 8, margin: "10px 0" }}>
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, color: "#47505c" }} title={disabled ? "Con factura no hace falta el remito" : undefined}>
        <input type="checkbox" checked={draft.wanted && !disabled} disabled={disabled} onChange={(e) => onChange({ ...draft, wanted: e.target.checked })} />
        Remito X (detalle, no válido como factura)
      </label>
      {draft.wanted && !disabled && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input name="remito-customer-name" autoComplete="off" placeholder="Cliente (opcional)" value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} style={{ width: 240 }} />
          <input name="remito-customer-doc" autoComplete="off" inputMode="numeric" placeholder="CUIT o DNI (opcional)" value={draft.doc} onChange={(e) => onChange({ ...draft, doc: e.target.value })} style={{ width: 180 }} />
          {error && <span style={{ color: "#8b1e1e", fontSize: 13, fontWeight: 700 }}>{error}</span>}
        </div>
      )}
    </div>
  );
}
