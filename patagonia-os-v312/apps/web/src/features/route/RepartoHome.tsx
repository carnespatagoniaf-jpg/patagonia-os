import { useEffect, useState } from "react";
import type { Page } from "../auth/permissions";
import { listCustomersWithBalance } from "../customers/customers-service";
import { money } from "./route-logic";
import { getVehicleStatus, listBranchesSplit, type Vehicle, type VehicleStatus } from "./route-service";
import { routesForDay, sheetProgress, todayAR, type RouteSheet } from "./delivery-logic";
import { listDeliveryRoutes, loadRouteSheet } from "./delivery-service";
import { repartoHomeSummary } from "./reparto-home";

interface TruckRow {
  vehicle: Vehicle;
  status: VehicleStatus | null;
}

/** Inicio del Sistema de Reparto (migración 217): cada camión en la calle, los recorridos de hoy y quién debe. */
export function RepartoHome({ onNavigate }: { onNavigate: (page: Page) => void }) {
  const [trucks, setTrucks] = useState<TruckRow[]>([]);
  const [sheets, setSheets] = useState<RouteSheet[]>([]);
  const [debtors, setDebtors] = useState<{ id: string; name: string; balance: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const today = todayAR();
      const [{ vehicles }, routes, customers] = await Promise.all([listBranchesSplit(), listDeliveryRoutes(), listCustomersWithBalance()]);
      const [statuses, todaySheets] = await Promise.all([
        Promise.all(vehicles.map((v) => getVehicleStatus(v.id).catch(() => null))),
        Promise.all(routesForDay(routes, today, null).today.map((r) => loadRouteSheet(r.id, today).catch(() => null)))
      ]);
      if (cancelled) return;
      setTrucks(vehicles.map((vehicle, i) => ({ vehicle, status: statuses[i] })));
      setSheets(todaySheets.filter((s): s is RouteSheet => s !== null));
      setDebtors(customers.filter((c) => c.active !== false).map((c) => ({ id: c.id, name: c.name, balance: c.balance })));
    }
    void load()
      .catch((err) => !cancelled && setMessage(err instanceof Error ? err.message : "No se pudo cargar el inicio."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const summary = repartoHomeSummary(
    trucks.map((t) => t.status),
    debtors
  );

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="panel">
        <h2 style={{ margin: 0 }}>Inicio</h2>
        <p className="muted" style={{ margin: "4px 0 0" }}>Lo que está en la calle desde la última rendición de cada camión.</p>
        {message && <p style={{ color: "#b42318" }}>{message}</p>}
      </section>

      <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <Tile label="Vendido en la calle" value={money(summary.sold)} />
        <Tile label="Cobrado" value={money(summary.paid)} />
        <Tile label="Quedó a cuenta" value={money(summary.onAccount)} />
        <Tile label="Te deben en total" value={money(summary.owed)} sub={`${summary.debtorCount} cliente${summary.debtorCount === 1 ? "" : "s"}`} />
      </div>

      <section className="panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <h3 style={{ margin: 0 }}>Camiones</h3>
          <button className="secondary" onClick={() => onNavigate("route_trucks")}>Cargar o rendir</button>
        </div>
        {loading ? <p className="muted">Cargando…</p> : trucks.length === 0 ? (
          <p className="muted">Todavía no hay camiones. Crealos en Camiones → "+ Nuevo camión".</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Camión</th>
                  <th className="num">Ventas</th>
                  <th className="num">Vendido</th>
                  <th className="num">Cobrado</th>
                  <th className="num hide-sm">Efectivo encima</th>
                  <th className="num hide-sm">Mercadería encima</th>
                </tr>
              </thead>
              <tbody>
                {trucks.map(({ vehicle, status }) => (
                  <tr key={vehicle.id}>
                    <td>
                      {vehicle.name}
                      {status?.since && <div className="cell-sub">Desde {new Date(status.since).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}</div>}
                    </td>
                    <td className="num">{status ? status.sales.count : "-"}</td>
                    <td className="num">{status ? money(status.sales.total) : "-"}</td>
                    <td className="num">{status ? money(status.sales.paid) : "-"}</td>
                    <td className="num hide-sm">{status ? money(status.accounts.filter((a) => a.cash).reduce((s, a) => s + a.balance, 0)) : "-"}</td>
                    <td className="num hide-sm">{status ? money(status.stock.reduce((s, x) => s + Math.max(x.stock, 0) * x.price, 0)) : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <h3 style={{ margin: 0 }}>Recorridos de hoy</h3>
          <button className="secondary" onClick={() => onNavigate("delivery_routes")}>Armar recorridos</button>
        </div>
        {loading ? <p className="muted">Cargando…</p> : sheets.length === 0 ? (
          <p className="muted">Hoy no hay recorridos.</p>
        ) : (
          <div style={{ display: "grid", gap: 10, marginTop: 8 }}>
            {sheets.map((s) => {
              const p = sheetProgress(s.stops);
              return (
                <div key={s.routeId} style={{ display: "grid", gap: 4 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <strong>{s.name}</strong>
                    <span>{p.done} de {p.total} paradas · vendido {money(p.sold)}</span>
                  </div>
                  <div style={{ height: 8, background: "var(--border, #e5e7eb)", borderRadius: 4, overflow: "hidden" }}>
                    <div style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%`, height: "100%", background: "#1a7f37" }} />
                  </div>
                  {(p.notHome > 0 || p.refused > 0) && <span className="muted" style={{ fontSize: 13 }}>{p.notHome} no estaba · {p.refused} no quiso</span>}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <h3 style={{ margin: 0 }}>Los que más deben</h3>
          <button className="secondary" onClick={() => onNavigate("customers")}>Ver clientes</button>
        </div>
        {summary.topDebtors.length === 0 ? <p className="muted">{loading ? "Cargando…" : "Nadie debe."}</p> : (
          <table className="data-table no-stack">
            <tbody>
              {summary.topDebtors.map((d) => (
                <tr key={d.id}>
                  <td>{d.name}</td>
                  <td className="num">{money(d.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <section className="panel" style={{ margin: 0 }}>
      <div className="muted" style={{ fontSize: 13 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700 }}>{value}</div>
      {sub && <div className="muted" style={{ fontSize: 12 }}>{sub}</div>}
    </section>
  );
}
