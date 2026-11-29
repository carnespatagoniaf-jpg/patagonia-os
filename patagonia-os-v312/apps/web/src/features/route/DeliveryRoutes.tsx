import { useCallback, useEffect, useMemo, useState } from "react";
import type { Customer } from "@patagonia/domain";
import { listCustomers } from "../customers/customers-service";
import { listBranchesSplit, type Vehicle } from "./route-service";
import { addStop, formatWeekdays, moveStop, routeDraftError, WEEKDAYS, type DeliveryRoute, type RouteStopDraft } from "./delivery-logic";
import { listDeliveryRoutes, listRouteStops, saveDeliveryRoute, saveRouteStops, setDeliveryRouteActive } from "./delivery-service";

interface Draft {
  id: string | null;
  name: string;
  vehicleId: string;
  weekdays: number[];
  notes: string;
  active: boolean;
  stops: RouteStopDraft[];
}

const emptyDraft = (vehicleId = ""): Draft => ({ id: null, name: "", vehicleId, weekdays: [], notes: "", active: true, stops: [] });

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Recorridos (migración 216): qué clientes visita cada camión, en qué orden y qué días. Dueño/admin, pestaña de Camiones. */
export function DeliveryRoutes() {
  const [routes, setRoutes] = useState<DeliveryRoute[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [showInactive, setShowInactive] = useState(false);

  const reload = useCallback(async () => {
    const [r, b, c] = await Promise.all([listDeliveryRoutes(), listBranchesSplit(), listCustomers()]);
    setRoutes(r);
    setVehicles(b.vehicles);
    setCustomers(c.filter((x) => x.active !== false));
  }, []);

  useEffect(() => {
    void reload().catch((err) => setMessage(err instanceof Error ? err.message : "No se pudieron leer los recorridos."));
  }, [reload]);

  const vehicleName = (id: string | null) => (id ? vehicles.find((v) => v.id === id)?.name ?? "Camión dado de baja" : "Cualquier camión");
  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);

  async function openRoute(r: DeliveryRoute) {
    setMessage("");
    setBusy(true);
    try {
      const stops = await listRouteStops(r.id);
      setDraft({ id: r.id, name: r.name, vehicleId: r.vehicleId ?? "", weekdays: r.weekdays, notes: r.notes ?? "", active: r.active, stops });
      setSearch("");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    if (!draft) return;
    const error = routeDraftError(draft.name, draft.stops);
    if (error) {
      setMessage(error);
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const id = await saveDeliveryRoute({ id: draft.id, name: draft.name, vehicleId: draft.vehicleId || null, weekdays: draft.weekdays, notes: draft.notes });
      const n = await saveRouteStops(id, draft.stops);
      await reload();
      setDraft(null);
      setMessage(`Recorrido "${draft.name.trim()}" guardado con ${n} cliente${n === 1 ? "" : "s"}.`);
    } catch (err) {
      setMessage(`No se pudo guardar: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive() {
    if (!draft?.id) return;
    if (draft.active && !window.confirm(`¿Dar de baja "${draft.name}"? Deja de aparecer en la hoja de ruta. Las visitas de antes quedan guardadas.`)) return;
    setBusy(true);
    try {
      await setDeliveryRouteActive(draft.id, !draft.active);
      await reload();
      setDraft(null);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const matches = useMemo(() => {
    const q = normalize(search.trim());
    if (!q || !draft) return [];
    const taken = new Set(draft.stops.map((s) => s.customerId));
    return customers
      .filter((c) => !taken.has(c.id) && (normalize(c.name).includes(q) || String(c.number ?? "") === q || (c.phone ?? "").includes(q)))
      .slice(0, 8);
  }, [search, customers, draft]);

  function updateStop(index: number, patch: Partial<RouteStopDraft>) {
    setDraft((d) => (d ? { ...d, stops: d.stops.map((s, i) => (i === index ? { ...s, ...patch } : s)) } : d));
  }

  const visible = routes.filter((r) => showInactive || r.active);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ margin: 0 }}>Recorridos</h2>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              Qué clientes visita cada camión, en qué orden y qué días. El repartidor los ve en Venta en ruta → Hoja de ruta.
            </p>
          </div>
          {!draft && <button onClick={() => { setDraft(emptyDraft(vehicles[0]?.id ?? "")); setMessage(""); }}>+ Nuevo recorrido</button>}
        </div>
        {message && <p style={{ marginBottom: 0 }}>{message}</p>}
      </section>

      {draft && (
        <section className="panel form-box" style={{ display: "grid", gap: 12 }}>
          <h3 style={{ margin: 0 }}>{draft.id ? `Editar: ${draft.name}` : "Nuevo recorrido"}</h3>
          <div className="form-grid">
            <label>
              Nombre
              <input value={draft.name} placeholder="Ej. Martes: Quilmes" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label>
              Camión
              <select value={draft.vehicleId} onChange={(e) => setDraft({ ...draft, vehicleId: e.target.value })}>
                <option value="">Cualquier camión</option>
                {vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
            <label>
              Nota para el repartidor
              <input value={draft.notes} placeholder="Opcional" onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
            </label>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>Qué días se hace</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="group" aria-label="Días del recorrido">
              {WEEKDAYS.map((d) => {
                const on = draft.weekdays.includes(d.day);
                return (
                  <button
                    key={d.day}
                    type="button"
                    aria-pressed={on}
                    className={on ? "" : "secondary"}
                    onClick={() => setDraft({ ...draft, weekdays: on ? draft.weekdays.filter((x) => x !== d.day) : [...draft.weekdays, d.day].sort() })}
                  >
                    {d.short}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            <h4 style={{ margin: 0 }}>Clientes, en el orden en que se visitan ({draft.stops.length})</h4>
            <input placeholder="Agregá un cliente: buscalo por nombre, número o teléfono" value={search} onChange={(e) => setSearch(e.target.value)} />
            {matches.length > 0 && (
              <div style={{ display: "grid", gap: 4 }}>
                {matches.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="secondary"
                    style={{ textAlign: "left" }}
                    onClick={() => {
                      setDraft({ ...draft, stops: addStop(draft.stops, { customerId: c.id, name: c.name, number: c.number, address: "", notes: "" }) });
                      setSearch("");
                    }}
                  >
                    + {c.number !== undefined ? `${c.number} · ` : ""}{c.name}{c.locality ? <span className="muted"> · {c.locality}</span> : null}
                  </button>
                ))}
              </div>
            )}
            {search.trim() && matches.length === 0 && <span className="muted">No hay clientes con eso (o ya están en el recorrido). Los clientes se crean en Clientes.</span>}

            {draft.stops.length > 0 && (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 36 }}>#</th>
                      <th>Cliente</th>
                      <th>Dirección / referencia</th>
                      <th className="hide-sm">Nota</th>
                      <th style={{ width: 120 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.stops.map((s, i) => (
                      <tr key={s.customerId}>
                        <td>{i + 1}</td>
                        <td>
                          {s.name}
                          {customerById.get(s.customerId)?.locality && <div className="cell-sub">{customerById.get(s.customerId)?.locality}</div>}
                        </td>
                        <td><input value={s.address} placeholder="Calle y número" aria-label={`Dirección de ${s.name}`} onChange={(e) => updateStop(i, { address: e.target.value })} /></td>
                        <td className="hide-sm"><input value={s.notes} placeholder="Ej. entrar por atrás" aria-label={`Nota de ${s.name}`} onChange={(e) => updateStop(i, { notes: e.target.value })} /></td>
                        <td>
                          <div className="row-actions">
                            <button className="secondary" aria-label={`Subir ${s.name}`} disabled={i === 0} onClick={() => setDraft({ ...draft, stops: moveStop(draft.stops, i, -1) })}>↑</button>
                            <button className="secondary" aria-label={`Bajar ${s.name}`} disabled={i === draft.stops.length - 1} onClick={() => setDraft({ ...draft, stops: moveStop(draft.stops, i, 1) })}>↓</button>
                            <button className="link-button" aria-label={`Sacar ${s.name}`} onClick={() => setDraft({ ...draft, stops: draft.stops.filter((_, j) => j !== i) })}>✕</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="form-actions">
            <button disabled={busy} onClick={() => void handleSave()}>{busy ? "Guardando…" : "Guardar recorrido"}</button>
            <button className="secondary" disabled={busy} onClick={() => { setDraft(null); setMessage(""); }}>Cancelar</button>
            {draft.id && (
              <button className="link-button" disabled={busy} onClick={() => void handleToggleActive()}>{draft.active ? "Dar de baja" : "Volver a activar"}</button>
            )}
          </div>
        </section>
      )}

      <section className="panel">
        {visible.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {routes.length === 0 ? "Todavía no hay recorridos. Armá el primero con \"+ Nuevo recorrido\"." : "No hay recorridos activos."}
          </p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Recorrido</th>
                  <th>Días</th>
                  <th>Camión</th>
                  <th className="num">Clientes</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id} className={`row-clickable${draft?.id === r.id ? " row-selected" : ""}`} onClick={() => void openRoute(r)}>
                    <td>
                      {r.name} {!r.active && <span className="badge">De baja</span>}
                      {r.notes && <div className="cell-sub">{r.notes}</div>}
                    </td>
                    <td>{formatWeekdays(r.weekdays)}</td>
                    <td>{vehicleName(r.vehicleId)}</td>
                    <td className="num">{r.stopCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {routes.some((r) => !r.active) && (
          <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 10, fontSize: 13 }}>
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Mostrar los dados de baja
          </label>
        )}
      </section>
    </div>
  );
}
