import { useMemo, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { can } from "../auth/permissions";
import { useActiveBranch } from "../branches/BranchProvider";
import { todayIso } from "../shifts/format";
import { PERIOD_LABELS, changePct, changeTone, compareRange, periodRange, type DateRange, type PeriodKey } from "./owner-summary";
import "./overview.css";
import "./reports.css";

// Piezas compartidas de "¿Cómo voy?", Reportes y Rentabilidad nuevos (2026-12).

/** "¿Cómo voy?" deja acá a qué pestaña de Reportes ir (la lee y la borra ReportsHome). */
export const REPORTS_TAB_KEY = "patagonia-reportes-pestana";

export const money = (n: number) => `${Math.round(n) < 0 ? "− " : ""}$ ${Math.abs(Math.round(n)).toLocaleString("es-AR")}`;
export const pctText = (n: number) => `${(Math.round(n * 10) / 10).toLocaleString("es-AR")}%`;
export const kgText = (n: number, unit: string | null) =>
  unit === "kg" ? `${n.toLocaleString("es-AR", { maximumFractionDigits: 1 })} kg` : `${n.toLocaleString("es-AR", { maximumFractionDigits: 1 })} u.`;
export const dmy = (iso: string) => iso.split("-").reverse().join("/");

export function Change({ now, before, goodWhenUp = true }: { now: number; before: number; goodWhenUp?: boolean }) {
  const p = changePct(now, before);
  const tone = changeTone(p, goodWhenUp);
  if (p === null || tone === null) return null;
  if (Math.abs(p) >= 200 && now > 0 && before > 0) return <span className={`ov-change ${tone}`}>↑ × {Math.round(now / before).toLocaleString("es-AR")}</span>;
  return <span className={`ov-change ${tone}`} title="Comparado con el período anterior">{p >= 0 ? "↑" : "↓"} {Math.abs(p).toLocaleString("es-AR")}%</span>;
}

export function Help({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ov-q" aria-label="Qué es" onClick={() => setOpen((v) => !v)}>?</button>
      {open && <span className="ov-help ov-help-pop">{text}</span>}
    </>
  );
}

/** Barrita horizontal: el largo es valor / máximo. */
export function MiniBar({ value, max, tone = "brand" }: { value: number; max: number; tone?: "brand" | "ok" | "warn" | "danger" }) {
  const w = max > 0 ? Math.max(2, Math.min(100, (value / max) * 100)) : 0;
  return <span className={`ov-minibar ${tone}`}><i style={{ width: `${w}%` }} /></span>;
}

export function Loading() {
  return <p className="muted">Cargando…</p>;
}

/** Período + sucursal, igual en las tres pantallas. Solo dueño/admin eligen "Todas las sucursales". */
export function usePeriodFilter(initial: PeriodKey = "mes") {
  const { profile } = useAuth();
  const { branchId, branches } = useActiveBranch();
  const seesMoney = can(profile, "treasury.manage");
  const today = todayIso();
  const [period, setPeriod] = useState<PeriodKey | "rango">(initial);
  const [custom, setCustom] = useState<DateRange>({ from: today, to: today });
  const [where, setWhere] = useState("todas");
  const range = period === "rango" ? custom : periodRange(period, today);
  const previous = compareRange(period, range);
  const branchIds = useMemo(
    () => (!seesMoney ? (branchId ? [branchId] : []) : where === "todas" ? branches.map((b) => b.id) : [where]),
    [seesMoney, branchId, branches, where]
  );
  const key = `${branchIds.join(",")}|${range.from}|${range.to}`;

  const bar = (
    <>
      <div className="ov-filters">
        <div className="ws-chips">
          {(Object.keys(PERIOD_LABELS) as PeriodKey[]).map((k) => (
            <button key={k} className={period === k ? "ws-chip active" : "ws-chip"} onClick={() => setPeriod(k)}>{PERIOD_LABELS[k]}</button>
          ))}
          <button className={period === "rango" ? "ws-chip active" : "ws-chip"} onClick={() => setPeriod("rango")}>Elegir fechas…</button>
        </div>
        {seesMoney && branches.length > 1 && (
          <select value={where} onChange={(e) => setWhere(e.target.value)} aria-label="Sucursal">
            <option value="todas">Todas las sucursales</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
      </div>
      {period === "rango" && (
        <div className="ws-form-row" style={{ marginBottom: 14, gap: 8 }}>
          <label className="ws-field">Desde<input type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
          <label className="ws-field">Hasta<input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></label>
        </div>
      )}
    </>
  );
  return { seesMoney, today, range, previous, branchIds, branches, key, bar, periodLabel: period === "rango" ? `${dmy(range.from)} al ${dmy(range.to)}` : PERIOD_LABELS[period] };
}
