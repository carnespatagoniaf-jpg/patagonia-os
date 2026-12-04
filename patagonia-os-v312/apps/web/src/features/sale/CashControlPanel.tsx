import { useCallback, useEffect, useState } from "react";
import { parseAmount } from "../../lib/money";
import { formatMoney } from "../shifts/format";
import type { useTreasury } from "../shifts/useTreasury";
import { CLOSE_OK_TOLERANCE } from "./cash-close";
import {
  countCashWithdrawals,
  countSafe,
  listPendingWithdrawals,
  listPosShiftCloses,
  listWithdrawalCounts,
  setScaleCloseControl,
  type PendingWithdrawal,
  type WithdrawalCount,
  listSafeAccounts,
  listSafeCounts,
  listSafeDeposits,
  listSafeWithdrawals,
  type SafeAccount,
  type SafeCount,
  type SafeDeposit,
  type SafeWithdrawal,
  type ShiftCloseRow
} from "./cash-control-service";
import { hasPosVoidPin, listOfflineSaleMoves, listPosVoidedSales, setPosVoidPin, type OfflineSaleMove, type VoidedSale } from "./pos-shift-service";
import { delayLabel, isValidAuthPin, minutesBetween } from "./void-sale";
import type { SupervisorRules } from "./supervisor";
import { SupervisorRulesBlock } from "./SupervisorRulesBlock";
import { PointSettingsBlock } from "./PointSettingsBlock";
import { QrSettingsBlock } from "./QrSettingsBlock";
import type { TreasuryAccount } from "@patagonia/domain";

// "Control de caja" para el dueño/admin, abajo de Mostrador (migraciones 117 y 164):
// los retiros de dinero sin contar (papelitos), el control de la balanza opcional,
// las ventas anuladas y los últimos cierres con el PRIMER conteo de cada cajera.

type Adjust = ReturnType<typeof useTreasury>["adjust"];

/** Retiros de dinero sin contar (migración 164): el dueño cuenta los papelitos y pone cuánto había. */
function WithdrawalsBlock({ branchId, pending, counts, onMessage, onChanged }: {
  branchId: string;
  pending: PendingWithdrawal[];
  counts: WithdrawalCount[];
  onMessage: (m: string) => void;
  onChanged: () => Promise<void>;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const total = pending.reduce((sum, w) => sum + w.amount, 0);
  const first = pending[0]?.number;
  const last = pending[pending.length - 1]?.number;

  async function submit() {
    const counted = parseAmount(input || "");
    if (!Number.isFinite(counted) || counted < 0) { onMessage("Poné cuánta plata contaste."); return; }
    setBusy(true);
    try {
      const r = await countCashWithdrawals(branchId, counted);
      setInput("");
      onMessage(Math.abs(r.difference) < 1
        ? `Retiros contados: da justo (${formatMoney(r.expected)}).`
        : `Retiros contados: ${r.difference < 0 ? "faltan" : "sobran"} ${formatMoney(Math.abs(r.difference))}. Quedó anotado en Efectivo.`);
      await onChanged();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : "No se pudieron contar los retiros.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ padding: 12, marginBottom: 14, display: "grid", gap: 8 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>Retiros sin contar</p>
      {pending.length === 0 ? (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>No hay retiros sin contar. Cada "Retiro de dinero" de Mostrador imprime un papelito con número.</p>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            Papelitos <strong>N.º {first}{last !== first ? ` a ${last}` : ""}</strong> · {pending.length} retiro{pending.length === 1 ? "" : "s"}
            <br />
            Tiene que haber <strong style={{ fontSize: 20 }}>{formatMoney(total)}</strong>
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input type="text" inputMode="decimal" placeholder="Contaste $" value={input} onChange={(e) => setInput(e.target.value)} style={{ width: 160 }} />
            <button disabled={busy} onClick={() => void submit()}>{busy ? "Guardando…" : "Contar"}</button>
          </div>
        </>
      )}
      {counts.length > 0 && (
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>
          Último conteo: {fmtDate(counts[0].createdAt)} · N.º {counts[0].numbers[0]}{counts[0].numbers.length > 1 ? ` a ${counts[0].numbers[counts[0].numbers.length - 1]}` : ""} · {diffText(counts[0].difference)}
        </p>
      )}
    </div>
  );
}

/** "Controlar la balanza al cerrar" (migración 164): opcional; apagado no aparece nada de la balanza al cerrar. */
function ScaleCloseToggle({ enabled, onChange, onMessage }: { enabled: boolean; onChange: (enabled: boolean) => void; onMessage: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function toggle(next: boolean) {
    setBusy(true);
    try {
      await setScaleCloseControl(next);
      onChange(next);
      onMessage(next ? "Listo: al cerrar la caja se pide el TOTAL DEL DÍA de la balanza." : "Listo: al cerrar la caja ya no se pide la balanza.");
    } catch (err) {
      onMessage(err instanceof Error ? err.message : "No se pudo cambiar.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <label className="panel" style={{ padding: 12, marginBottom: 14, display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
      <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
      <span>
        <strong>Controlar la balanza al cerrar</strong>
        <span className="muted" style={{ display: "block", fontSize: 13 }}>
          Al cerrar pide el "TOTAL DEL DÍA" que imprime la balanza y lo compara con lo cobrado. Si no lo usás, dejalo apagado.
        </span>
      </span>
    </label>
  );
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", hourCycle: "h23", minute: "2-digit" });
}

function diffText(diff: number | null) {
  if (diff === null) return "-";
  if (Math.abs(diff) < 1) return "justo";
  if (Math.abs(diff) <= CLOSE_OK_TOLERANCE) return `${diff > 0 ? "+" : "−"}${formatMoney(Math.abs(diff))}`;
  return diff > 0 ? `sobra ${formatMoney(diff)}` : `falta ${formatMoney(-diff)}`;
}

function diffClass(diff: number | null) {
  if (diff === null) return "muted";
  return Math.abs(diff) <= CLOSE_OK_TOLERANCE ? "num-positive" : "num-negative";
}

function SafeBlock({ safe, onMessage, adjust, onChanged }: { safe: SafeAccount; onMessage: (m: string) => void; adjust: Adjust; onChanged: () => Promise<void> }) {
  const [lastCount, setLastCount] = useState<SafeCount | null>(null);
  const [deposits, setDeposits] = useState<SafeDeposit[]>([]);
  const [withdrawals, setWithdrawals] = useState<SafeWithdrawal[]>([]);
  const [mode, setMode] = useState<null | "count" | "withdraw">(null);
  const [amountInput, setAmountInput] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [countResult, setCountResult] = useState<{ expected: number; difference: number } | null>(null);
  const [showDeposits, setShowDeposits] = useState(false);

  const load = useCallback(async () => {
    const counts = await listSafeCounts(safe.id, 1);
    const since = counts[0]?.createdAt ?? null;
    setLastCount(counts[0] ?? null);
    const [d, w] = await Promise.all([listSafeDeposits(safe.id, since), listSafeWithdrawals(safe.id, since)]);
    setDeposits(d);
    setWithdrawals(w);
  }, [safe.id]);

  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

  async function submit() {
    onMessage("");
    const amount = parseAmount(amountInput || "");
    if (!Number.isFinite(amount) || amount < 0 || (mode === "withdraw" && amount <= 0)) {
      onMessage("Poné un monto válido.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "count") {
        setCountResult(await countSafe(safe.id, amount, reason));
      } else {
        await adjust({ accountId: safe.id, amount, direction: "out", reason: reason.trim() || "Saqué plata de la caja fuerte" });
        onMessage(`Anotado: sacaste ${formatMoney(amount)} de la caja fuerte.`);
      }
      setAmountInput("");
      setReason("");
      setMode(null);
      await onChanged();
      await load();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  const active = deposits.filter((d) => !d.voidedAt);
  const voided = deposits.filter((d) => d.voidedAt);

  return (
    <div className="panel" style={{ padding: 14, marginBottom: 14 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>{safe.name}</p>
      <p style={{ margin: "4px 0", fontSize: 20 }}>
        Tiene que haber <strong>{formatMoney(safe.balance)}</strong>
      </p>
      <p className="muted" style={{ margin: "0 0 10px", fontSize: 13 }}>
        {lastCount
          ? `Último conteo: ${fmtDate(lastCount.createdAt)} (${diffText(lastCount.difference)}). Desde entonces: `
          : "Desde el primer retiro: "}
        {active.length} papelito{active.length === 1 ? "" : "s"} por {formatMoney(active.reduce((s, d) => s + d.amount, 0))}
        {withdrawals.length > 0 && `, sacaste ${formatMoney(withdrawals.reduce((s, w) => s + w.amount, 0))}`}
        {voided.length > 0 && ` · ${voided.length} retiro${voided.length === 1 ? "" : "s"} anulado${voided.length === 1 ? "" : "s"}`}.
      </p>

      {countResult && (
        <div className={Math.abs(countResult.difference) <= CLOSE_OK_TOLERANCE ? "message" : "message warning"} style={{ margin: "0 0 10px" }}>
          {countResult.difference === 0
            ? "La caja fuerte da justo."
            : countResult.difference > 0
              ? `Sobran ${formatMoney(countResult.difference)} en la caja fuerte (alguien guardó sin anotar).`
              : `Faltan ${formatMoney(-countResult.difference)} en la caja fuerte: hay papelitos sin la plata. Revisá los retiros de abajo.`}{" "}
          El saldo quedó igual a lo que contaste.
        </div>
      )}

      {mode ? (
        <div style={{ display: "grid", gap: 8, maxWidth: 360 }}>
          <input
            type="text"
            inputMode="decimal"
            autoFocus
            placeholder={mode === "count" ? "Cuánta plata contaste" : "Cuánto sacaste"}
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
          />
          <input placeholder={mode === "count" ? "Nota (opcional)" : "Para qué (ej. depósito al banco)"} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div style={{ display: "flex", gap: 8 }}>
            <button disabled={busy} onClick={submit}>{busy ? "Guardando…" : mode === "count" ? "Comparar" : "Anotar"}</button>
            <button className="secondary" onClick={() => setMode(null)}>Cancelar</button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button onClick={() => { setCountResult(null); setMode("count"); }}>Contar caja fuerte</button>
          <button className="secondary" onClick={() => setMode("withdraw")}>Saqué plata</button>
          <button className="secondary" onClick={() => setShowDeposits((v) => !v)}>{showDeposits ? "Ocultar papelitos" : "Ver papelitos"}</button>
        </div>
      )}

      {showDeposits && (
        deposits.length === 0 ? (
          <p className="muted" style={{ marginTop: 10 }}>No hay retiros desde el último conteo.</p>
        ) : (
          <table className="data-table" style={{ marginTop: 10 }}>
            <thead>
              <tr><th>N.º</th><th>Cuándo</th><th>Cajera</th><th className="num">Monto</th></tr>
            </thead>
            <tbody>
              {deposits.map((d) => (
                <tr key={d.id} style={d.voidedAt ? { opacity: 0.5, textDecoration: "line-through" } : undefined}>
                  <td>{d.number}</td>
                  <td>{fmtDate(d.createdAt)}</td>
                  <td>{d.employeeName ?? d.createdByName ?? "-"}{d.voidedAt ? " · anulado" : ""}</td>
                  <td className="num">{formatMoney(d.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
    </div>
  );
}

// PIN de autorización para anular ventas (149). Para cambiarlo o sacarlo hay
// que saber el actual: las cajeras suelen usar el mismo usuario que el dueño.
function VoidPinBlock({ onMessage, onChange }: { onMessage: (m: string) => void; onChange: (hasPin: boolean) => void }) {
  const [hasPin, setHasPin] = useState<boolean | null>(null);
  const [editing, setEditing] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void hasPosVoidPin().then(setHasPin).catch(() => setHasPin(null));
  }, []);

  async function save(remove: boolean) {
    setError("");
    if (!remove && !isValidAuthPin(next)) {
      setError("El PIN nuevo tiene que ser de 4 a 6 números.");
      return;
    }
    if (hasPin && !current.trim()) {
      setError("Poné el PIN actual.");
      return;
    }
    setBusy(true);
    try {
      const result = await setPosVoidPin(hasPin ? current.trim() : null, remove ? null : next.trim());
      if (!result.ok) {
        setError(result.error ?? "No se pudo guardar.");
        return;
      }
      setHasPin(!remove);
      onChange(!remove);
      setEditing(false);
      setCurrent("");
      setNext("");
      onMessage(remove ? "PIN para anular sacado: cualquiera puede anular (con motivo)." : "PIN para anular guardado. Desde ahora anular una venta lo pide.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  const pinInput = (value: string, set: (v: string) => void, placeholder: string) => (
    <input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} placeholder={placeholder} value={value} onChange={(e) => set(e.target.value.replace(/\D/g, ""))} />
  );

  return (
    <div className="panel" style={{ padding: "10px 14px", marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontWeight: 700 }}>PIN para anular ventas:</span>
        <span className={hasPin === false ? "num-negative" : "muted"} style={{ fontSize: 13, flex: 1, minWidth: 180 }}>
          {hasPin === null ? "cargando…" : hasPin ? "activado (no se lo des a las cajeras)" : "sin PIN, cualquiera puede anular"}
        </span>
        {!editing && hasPin !== null && (
          <button className="secondary" onClick={() => setEditing(true)}>{hasPin ? "Cambiar PIN" : "Poner PIN"}</button>
        )}
      </div>
      {editing && (
        <div style={{ display: "grid", gap: 8, maxWidth: 320, marginTop: 10 }}>
          {hasPin && pinInput(current, setCurrent, "PIN actual")}
          {pinInput(next, setNext, hasPin ? "PIN nuevo (4 a 6 números)" : "PIN (4 a 6 números)")}
          {error && <p style={{ color: "#a52424", margin: 0 }}>{error}</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button disabled={busy} onClick={() => void save(false)}>{busy ? "Guardando…" : "Guardar"}</button>
            {hasPin && <button className="secondary" disabled={busy} onClick={() => void save(true)}>Sacar PIN</button>}
            <button className="secondary" onClick={() => { setEditing(false); setError(""); }}>Cancelar</button>
          </div>
          {hasPin && <p className="muted" style={{ margin: 0, fontSize: 12 }}>¿Te lo olvidaste? Pedí a soporte que lo borre.</p>}
        </div>
      )}
    </div>
  );
}

const VOIDED_PREVIEW = 5;

function VoidedSalesBlock({ sales }: { sales: VoidedSale[] }) {
  const [showAll, setShowAll] = useState(false);
  const total = sales.reduce((sum, s) => sum + s.total, 0);
  const late = sales.filter((s) => minutesBetween(s.soldAt, s.voidedAt) >= 10).length;
  const visible = showAll ? sales : sales.slice(0, VOIDED_PREVIEW);
  return (
    <>
      <p style={{ margin: "6px 0", fontWeight: 700 }}>Ventas anuladas (14 días)</p>
      <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
        {sales.length === 0
          ? "No se anuló ninguna venta en estos días."
          : `${sales.length} por ${formatMoney(total)}.`}
        {late > 0 && <span className="num-negative"> {late} se anul{late === 1 ? "ó" : "aron"} 10 minutos o más después de venderse: revisalas.</span>}
      </p>
      {sales.length > 0 && (
        <div style={{ overflowX: "auto", marginBottom: 14 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Vendida</th>
                <th>Anulada</th>
                <th className="num">Monto</th>
                <th>Motivo</th>
                <th>Cajera</th>
                <th>Con PIN</th>
                <th>Qué era</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => {
                const late = minutesBetween(s.soldAt, s.voidedAt) >= 10;
                return (
                  <tr key={s.id}>
                    <td>{fmtDate(s.soldAt)}</td>
                    <td className={late ? "num-negative" : undefined}>{delayLabel(minutesBetween(s.soldAt, s.voidedAt))}</td>
                    <td className="num">{formatMoney(s.total)}</td>
                    <td>{s.reason ?? <span className="muted">sin motivo (antes del cambio)</span>}</td>
                    <td>{s.cashierName ?? s.voidedByName ?? "-"}</td>
                    <td>{s.authorized ? "Sí" : <span className="muted">No</span>}</td>
                    <td style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.items ?? ""}>{s.items ?? "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {sales.length > VOIDED_PREVIEW && (
            <button className="secondary" style={{ marginTop: 8 }} onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Ver menos" : `Ver las ${sales.length}`}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Ventas hechas sin internet que se subieron a otro turno porque el suyo ya estaba cerrado (184). La plata en
 * Tesorería está bien, pero explican una diferencia en las DOS cajas: sobra en la del turno donde se cobró y falta en
 * la del turno donde se subió.
 */
function OfflineMovesBlock({ moves }: { moves: OfflineSaleMove[] }) {
  if (moves.length === 0) return null;
  return (
    <div style={{ margin: "14px 0" }}>
      <p style={{ margin: "6px 0", fontWeight: 700 }}>Ventas sin internet que se subieron a otro turno (30 días)</p>
      <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
        Se cobraron sin internet y, cuando volvió la conexión, su turno ya estaba cerrado: se sumaron al turno siguiente.
        La plata en Tesorería está bien, pero la parte en efectivo hace que sobre en la caja del primer turno y falte lo mismo en la del segundo.
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Se cobró</th>
              <th>Turno donde se cobró</th>
              <th>Se subió al turno de</th>
              <th className="num">Total</th>
              <th className="num">En efectivo</th>
            </tr>
          </thead>
          <tbody>
            {moves.map((m) => (
              <tr key={m.saleId}>
                <td>{m.soldAt ? fmtDate(m.soldAt) : <span className="muted">sin hora</span>}{m.voided ? <span className="muted"> · anulada</span> : ""}</td>
                <td>{m.originalCashier ?? "-"} <span className="muted">· {fmtDate(m.originalOpenedAt)}</span></td>
                <td>{m.newCashier ?? "-"} <span className="muted">· {fmtDate(m.newOpenedAt)}</span></td>
                <td className="num">{formatMoney(m.total)}</td>
                <td className="num">{m.cashAmount > 0 ? formatMoney(m.cashAmount) : "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CashControlPanel({ branchId, onMessage, adjust, onVoidPinChange, refreshKey, scaleCloseControl, onScaleCloseControlChange, supervisor, requireUnlock, point, qr }: {
  branchId: string;
  onMessage: (m: string) => void;
  adjust: Adjust;
  onVoidPinChange: (hasPin: boolean) => void;
  /** Cambia cuando se anula una venta del turno, para recargar la lista. */
  refreshKey: number;
  scaleCloseControl: boolean;
  onScaleCloseControlChange: (enabled: boolean) => void;
  /** Supermercado (migración 261): reglas de la clave del supervisor. */
  supervisor?: { rules: SupervisorRules; hasPin: boolean | null; onSaved: (rules: SupervisorRules) => void };
  /** Caja a ciegas estricta: abrir este panel (que muestra cómo cerró cada cajera) pide la clave del supervisor. */
  requireUnlock?: () => Promise<boolean>;
  /** Supermercado (migración 261): posnet integrado de Mercado Pago. */
  point?: { accounts: TreasuryAccount[]; onChanged: () => void };
  /** QR de Mercado Pago con el importe en la pantalla de la caja (286, todas las empresas). */
  qr?: { accounts: TreasuryAccount[]; multiRegister: boolean; onChanged: () => void };
}) {
  const [open, setOpen] = useState(false);
  const [safes, setSafes] = useState<SafeAccount[]>([]);
  const [pending, setPending] = useState<PendingWithdrawal[]>([]);
  const [counts, setCounts] = useState<WithdrawalCount[]>([]);
  const [closes, setCloses] = useState<ShiftCloseRow[]>([]);
  const [voided, setVoided] = useState<VoidedSale[]>([]);
  const [moves, setMoves] = useState<OfflineSaleMove[]>([]);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [s, c, v, w, wc, om] = await Promise.all([
        listSafeAccounts(),
        listPosShiftCloses(branchId, 14),
        listPosVoidedSales(branchId, 14).catch(() => []),
        listPendingWithdrawals(branchId).catch(() => []),
        listWithdrawalCounts(branchId),
        listOfflineSaleMoves(branchId).catch(() => [])
      ]);
      // Las cuentas "Caja fuerte" del sistema anterior: solo si les queda saldo (se pasa a Efectivo con una transferencia).
      setSafes(s.filter((safe) => Math.abs(safe.balance) >= 1));
      setPending(w);
      setCounts(wc);
      setCloses(c);
      setVoided(v);
      setMoves(om);
    } catch (err) {
      onMessage(err instanceof Error ? err.message : "No se pudo cargar el control de caja.");
    } finally {
      setLoading(false);
    }
  }, [branchId, onMessage]);

  useEffect(() => {
    if (open) void reload();
  }, [open, reload, refreshKey]);

  return (
    <section className="panel" style={{ marginTop: 18 }}>
      <div className="panel-title">
        <h2>Control de caja</h2>
        <button
          className="secondary"
          onClick={async () => {
            if (!open && requireUnlock && !(await requireUnlock())) return;
            setOpen((v) => !v);
          }}
        >
          {open ? "Ocultar" : requireUnlock ? "Ver retiros, anuladas y cierres (clave del supervisor)" : "Ver retiros, anuladas y cierres"}
        </button>
      </div>
      {!open ? (
        <p className="muted" style={{ margin: 0 }}>Los retiros de dinero para contar, las ventas anuladas y cómo cerró cada cajera.</p>
      ) : loading && closes.length === 0 ? (
        <p className="muted">Cargando…</p>
      ) : (
        <>
          <WithdrawalsBlock branchId={branchId} pending={pending} counts={counts} onMessage={onMessage} onChanged={reload} />
          <ScaleCloseToggle enabled={scaleCloseControl} onChange={onScaleCloseControlChange} onMessage={onMessage} />
          {safes.length > 0 && (
            <>
              <p className="muted" style={{ margin: "0 0 6px", fontSize: 13 }}>
                Caja fuerte del sistema anterior: los retiros nuevos ya no van acá, la plata queda en Efectivo. Para pasar este saldo a Efectivo, hacé una transferencia en Tesorería.
              </p>
              {safes.map((safe) => <SafeBlock key={safe.id} safe={safe} onMessage={onMessage} adjust={adjust} onChanged={reload} />)}
            </>
          )}

          {supervisor && <SupervisorRulesBlock rules={supervisor.rules} hasPin={supervisor.hasPin} onSaved={supervisor.onSaved} onMessage={onMessage} />}
          <VoidPinBlock onMessage={onMessage} onChange={onVoidPinChange} />
          {qr && <QrSettingsBlock branchId={branchId} accounts={qr.accounts} multiRegister={qr.multiRegister} onMessage={onMessage} onChanged={qr.onChanged} />}
          {point && <PointSettingsBlock branchId={branchId} accounts={point.accounts} onMessage={onMessage} onChanged={point.onChanged} />}
          <VoidedSalesBlock sales={voided} />
          <OfflineMovesBlock moves={moves} />

          <p style={{ margin: "6px 0", fontWeight: 700 }}>Últimos cierres (14 días)</p>
          <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
            "Primer conteo" es lo que dio la primera vez que la cajera contó, antes de corregir nada.
          </p>
          {closes.length === 0 ? (
            <p className="muted">No hay turnos en estos días.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Turno</th>
                    <th>Cajera</th>
                    <th className="num">Primer conteo</th>
                    <th className="num">Al cerrar</th>
                    <th className="num">Controles</th>
                    <th className="num">Retiros</th>
                    <th>Otros medios</th>
                  </tr>
                </thead>
                <tbody>
                  {closes.map((c) => {
                    const otherIssues = c.lastAccounts.filter((a) => a.difference !== null && Math.abs(a.difference) > CLOSE_OK_TOLERANCE);
                    return (
                      <tr key={c.id}>
                        <td>{fmtDate(c.openedAt)}{c.status === "open" ? " · abierto" : ""}</td>
                        <td>{c.cashierName ?? "-"}{c.cashierWithPin ? "" : <span className="muted"> (sin PIN)</span>}</td>
                        <td className={`num ${diffClass(c.firstCashDifference)}`}>{c.attempts > 0 ? diffText(c.firstCashDifference) : "-"}</td>
                        <td className={`num ${diffClass(c.difference)}`}>{diffText(c.difference)}</td>
                        <td className="num">
                          {c.attempts}
                          {c.paymentChanges > 0 && <span className="muted"> · {c.paymentChanges} venta{c.paymentChanges === 1 ? "" : "s"} corregida{c.paymentChanges === 1 ? "" : "s"}</span>}
                        </td>
                        <td className="num">{c.safeCount > 0 ? `${formatMoney(c.safeTotal)} (${c.safeCount})` : "-"}</td>
                        <td>
                          {c.lastAccounts.length === 0
                            ? <span className="muted">-</span>
                            : otherIssues.length === 0
                              ? <span className="num-positive">dan bien</span>
                              : otherIssues.map((a) => <span key={a.name} className="num-negative" style={{ display: "block" }}>{a.name}: {diffText(a.difference)}</span>)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
