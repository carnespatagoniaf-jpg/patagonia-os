import { useEffect, useMemo, useRef, useState } from "react";
import type { TreasuryAccount } from "@patagonia/domain";
import { parseAmount } from "../../lib/money";
import { formatMoney } from "../shifts/format";
import { listPosCollectionCustomers, registerPosCustomerCollection, type PosCollectionCustomer, type PosCustomerCollection } from "./pos-account-collection-service";

function balanceLabel(balance: number): string {
  if (balance > 0) return `Debe ${formatMoney(balance)}`;
  if (balance < 0) return `A favor ${formatMoney(-balance)}`;
  return "Sin deuda";
}

export function PosAccountCollection({ branchId, shiftId, accounts, disabled, onCollected, onMessage }: {
  branchId: string;
  shiftId: string;
  accounts: TreasuryAccount[];
  disabled: boolean;
  onCollected: (collection: PosCustomerCollection) => void;
  onMessage: (message: string) => void;
}) {
  const [customers, setCustomers] = useState<PosCollectionCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [amountText, setAmountText] = useState("");
  const [accountId, setAccountId] = useState("");
  const [notes, setNotes] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef<{ fingerprint: string; id: string } | null>(null);
  const storageKey = `pos-customer-collection:${branchId}:${shiftId}`;
  const eligibleAccounts = useMemo(() => accounts.filter((a) => a.active && a.paymentMethod && !a.isSafe && !a.chequeRole
    && (!a.branchId || a.branchId === branchId)), [accounts, branchId]);
  const selected = customers.find((c) => c.id === customerId);
  const selectedAccount = eligibleAccounts.find((a) => a.id === accountId);
  const amount = parseAmount(amountText);
  const matches = customers.filter((c) => {
    const q = search.trim().toLocaleLowerCase("es-AR");
    return !q || [c.name, String(c.number ?? ""), c.phone ?? ""].some((v) => v.toLocaleLowerCase("es-AR").includes(q));
  });

  async function refresh() {
    setLoading(true);
    try {
      const rows = await listPosCollectionCustomers(branchId);
      setCustomers(rows);
      if (customerId && !rows.some((c) => c.id === customerId)) setCustomerId("");
    } catch (err) {
      onMessage(err instanceof Error ? err.message : "No se pudo consultar el saldo de los clientes.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); /* Se consulta al abrir la pestaña. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, shiftId]);
  useEffect(() => { setConfirming(false); }, [customerId, amountText, accountId, notes]);

  async function submit() {
    if (saving || disabled) return;
    if (!selected || !selectedAccount || !Number.isFinite(amount) || amount <= 0
      || Math.abs(Math.round(amount * 100) - amount * 100) > 0.000001) {
      onMessage("Elegí un cliente, un importe válido y una cuenta de cobro.");
      return;
    }
    if (!confirming) { setConfirming(true); return; }
    const fingerprint = JSON.stringify([shiftId, selected.id, selectedAccount.id, amount, notes.trim()]);
    if (!pending.current) {
      try { pending.current = JSON.parse(sessionStorage.getItem(storageKey) ?? "null"); } catch { pending.current = null; }
    }
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, id: crypto.randomUUID() };
    try { sessionStorage.setItem(storageKey, JSON.stringify(pending.current)); } catch { /* El identificador sigue en memoria. */ }
    setSaving(true);
    try {
      const result = await registerPosCustomerCollection({ requestId: pending.current!.id, customerId: selected.id,
        branchId, shiftId, accountId: selectedAccount.id, amount, notes: notes.trim() || undefined });
      pending.current = null;
      try { sessionStorage.removeItem(storageKey); } catch { /* El cobro ya quedó registrado. */ }
      onCollected({ id: result.id, customerName: selected.name, accountName: selectedAccount.name,
        amount, paymentMethod: selectedAccount.paymentMethod ?? "" });
      onMessage(`Cobro registrado a ${selected.name}: ${formatMoney(amount)}. ${balanceLabel(result.balance)}.`);
      setAmountText(""); setNotes(""); setCustomerId(""); setConfirming(false);
      await refresh();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : "No se pudo confirmar el cobro. Revisá la conexión y reintentá.");
    } finally { setSaving(false); }
  }

  return <div style={{ marginTop: 10 }}>
    <p className="muted" style={{ margin: "6px 0" }}>El pago baja la deuda o deja saldo a favor del cliente y entra a la cuenta elegida.</p>
    {!selected ? <>
      <input aria-label="Buscar cliente para cobrar a cuenta" placeholder="Buscar por nombre, número o teléfono"
        value={search} onChange={(e) => setSearch(e.target.value)} disabled={saving || disabled} />
      {loading ? <p className="muted">Cargando saldos…</p> : <div style={{ maxHeight: 190, overflowY: "auto" }}>
        {matches.length === 0 && <p className="muted">No hay clientes activos que coincidan.</p>}
        {matches.map((c) => <button type="button" className="secondary" key={c.id}
          style={{ display: "block", width: "100%", marginTop: 5, textAlign: "left" }}
          onClick={() => { setCustomerId(c.id); setSearch(""); }} disabled={saving || disabled}>
          {c.name}{c.number ? ` · N.º ${c.number}` : ""} · {balanceLabel(c.balance)}
        </button>)}
      </div>}
    </> : <>
      <p><strong>{selected.name}</strong> · {balanceLabel(selected.balance)}{" "}
        <button type="button" className="secondary" onClick={() => setCustomerId("")} disabled={saving || disabled}>Cambiar</button></p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <label>Importe $ <input aria-label="Importe del cobro a cuenta" type="text" inputMode="decimal"
          value={amountText} onChange={(e) => setAmountText(e.target.value)} disabled={saving || disabled} style={{ width: 130 }} /></label>
        <label>Entra en <select aria-label="Cuenta del cobro a cuenta" value={accountId}
          onChange={(e) => setAccountId(e.target.value)} disabled={saving || disabled}>
          <option value="">Elegí una cuenta</option>
          {eligibleAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select></label>
      </div>
      <label style={{ display: "block", marginTop: 8 }}>Nota (opcional)
        <input aria-label="Nota del cobro a cuenta" value={notes} maxLength={1000}
          onChange={(e) => setNotes(e.target.value)} disabled={saving || disabled} style={{ width: "100%" }} /></label>
      {selectedAccount?.paymentMethod !== "cash" && selectedAccount &&
        <p className="muted">Confirmá el ingreso en {selectedAccount.name} antes de registrar el cobro.</p>}
      {confirming && <p className="pos-confirm-banner">Vas a cobrar {formatMoney(amount)} a {selected.name} en {selectedAccount?.name}.
        Después del cobro: {balanceLabel(selected.balance - amount)}.</p>}
      <button type="button" className="charge-button" disabled={saving || disabled || loading}
        onClick={() => void submit()}>{saving ? "Registrando…" : confirming ? "Confirmar cobro a cuenta" : "Cobrar a cuenta"}</button>
      <button type="button" className="secondary" onClick={() => void refresh()} disabled={saving || disabled || loading}
        style={{ marginLeft: 8 }}>Actualizar saldo</button>
    </>}
  </div>;
}
