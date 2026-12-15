import { useEffect, useState } from "react";
import { Store } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { formatMoney } from "../shifts/format";
import { ownerTodayLines, ownerTodayTotal, visibleBranches, type OwnerTodayRow } from "./owner-today";

/**
 * "Hoy en tus locales" arriba de Inicio, solo dueño/administrador (migración 186): cada sucursal con lo vendido hoy,
 * la caja, los cierres y las anuladas, para mirarlo desde el celular. Si la consulta falla (por ejemplo, antes de la
 * migración) no muestra nada.
 */
export function OwnerToday() {
  const [rows, setRows] = useState<OwnerTodayRow[] | null>(null);

  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;
    const load = () =>
      void supabase!.rpc("owner_today").then(({ data, error }) => {
        if (cancelled || error || !Array.isArray(data)) return;
        setRows(
          (data as Record<string, unknown>[]).map((r) => ({
            branchId: String(r.branch_id),
            branchName: String(r.branch_name ?? ""),
            isVehicle: r.is_vehicle === true,
            salesTotal: Number(r.sales_total ?? 0),
            salesCount: Number(r.sales_count ?? 0),
            lastSaleAt: (r.last_sale_at as string | null) ?? null,
            voidedCount: Number(r.voided_count ?? 0),
            voidedTotal: Number(r.voided_total ?? 0),
            openSince: (r.open_since as string | null) ?? null,
            openCashier: (r.open_cashier as string | null) ?? null,
            closesToday: Number(r.closes_today ?? 0),
            closeDifference: r.close_difference === null || r.close_difference === undefined ? null : Number(r.close_difference)
          }))
        );
      });
    load();
    // Se actualiza sola cada 2 minutos mientras Inicio está abierto.
    const timer = window.setInterval(load, 120_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return rows ? <OwnerTodaySummary rows={rows} /> : null;
}

export function OwnerTodaySummary({ rows }: { rows: OwnerTodayRow[] }) {
  const shown = visibleBranches(rows);
  if (shown.length === 0) return null;
  const total = ownerTodayTotal(shown);

  return (
    <section className="panel owner-today" aria-labelledby="owner-today-title">
      <div className="panel-title">
        <h2 id="owner-today-title"><Store size={18} aria-hidden="true" /> Hoy en tus locales</h2>
        <div className="owner-today-total">
          <span>Ventas de hoy:</span>
          <strong>{formatMoney(total.total)}</strong>
        </div>
      </div>
      <ul className="owner-today-grid">
        {shown.map((r) => {
          const noShiftToday = !r.openSince && r.closesToday === 0 && r.salesCount === 0;
          const hasActivity = r.voidedCount > 0 || Boolean(r.lastSaleAt);
          const showSales = r.salesCount > 0 || r.salesTotal !== 0;
          // Los cierres y sus diferencias conservan el texto, el tono y el umbral existentes.
          const lines = ownerTodayLines({ ...r, voidedCount: 0 });
          return (
            <li key={r.branchId} className="owner-today-card">
              <h3>{r.branchName}</h3>
              {lines.map((line, index) => (
                <p key={line.text} className={`owner-today-line ${line.tone}`}>
                  {index === 0 && noShiftToday ? (hasActivity ? "Caja cerrada" : "Caja sin abrir") : line.text}
                </p>
              ))}
              {r.voidedCount > 0 && (
                <p className="owner-today-voided">
                  {r.voidedCount === 1 ? "1 venta anulada" : `${r.voidedCount} ventas anuladas`}
                  {" · "}<strong>{formatMoney(r.voidedTotal)}</strong>
                </p>
              )}
              {showSales && (
                <p className="owner-today-sales">
                  <strong>{formatMoney(r.salesTotal)}</strong>
                  <span>{r.salesCount === 1 ? "1 venta" : `${r.salesCount} ventas`}</span>
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
