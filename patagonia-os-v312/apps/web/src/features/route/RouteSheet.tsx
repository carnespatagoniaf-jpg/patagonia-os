import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { money, type QueuedRouteSale } from "./route-logic";
import {
  formatWeekdays,
  mapsLink,
  mergeSheet,
  nextStopIndex,
  routesForDay,
  sheetProgress,
  stopDone,
  todayAR,
  VISIT_LABELS,
  WEEKDAYS,
  isoWeekday,
  type DeliveryRoute,
  type PendingVisitMark,
  type RouteSheet as Sheet,
  type SheetStop,
  type VisitStatus
} from "./delivery-logic";
import {
  listDeliveryRoutes,
  loadRouteSheet,
  readCachedRoutes,
  readCachedSheet,
  readVisitMarks,
  sendVisitMark,
  writeCachedRoutes,
  writeCachedSheet,
  writeVisitMarks
} from "./delivery-service";

const CHOSEN_ROUTE_KEY = "patagonia-route-sheet-route";

function isNetworkError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
  return !navigator.onLine || /fetch|network|Load failed|timeout|ERR_/i.test(text);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
}

/**
 * Hoja de ruta del día (migración 245), adentro de Venta en ruta: las paradas del recorrido en orden, cuánto debe
 * cada cliente, "Vender" (abre la venta con el cliente elegido) y "No estaba" / "No quiso". Anda sin señal: la hoja
 * queda guardada en el teléfono y las marcas se suben solas cuando vuelve la señal.
 */
export function RouteSheet(props: {
  vehicleId: string;
  online: boolean;
  queue: QueuedRouteSale[];
  onSell: (customerId: string) => void;
}) {
  const { vehicleId, online, queue, onSell } = props;
  const date = todayAR();
  const [routes, setRoutes] = useState<DeliveryRoute[]>(() => readCachedRoutes());
  const [routeId, setRouteId] = useState<string>(() => localStorage.getItem(CHOSEN_ROUTE_KEY) ?? "");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [marks, setMarks] = useState<PendingVisitMark[]>(() => readVisitMarks());
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [noteFor, setNoteFor] = useState<{ customerId: string; status: VisitStatus; note: string } | null>(null);
  const syncing = useRef(false);

  useEffect(() => {
    void listDeliveryRoutes()
      .then((list) => {
        setRoutes(list);
        writeCachedRoutes(list);
      })
      .catch((err) => {
        if (!isNetworkError(err)) setMessage(`No se pudieron leer los recorridos: ${errorText(err)}`);
      });
  }, []);

  const { today, other } = useMemo(() => routesForDay(routes, date, vehicleId), [routes, date, vehicleId]);
  const available = useMemo(() => [...today, ...other], [today, other]);
  const activeRouteId = available.some((r) => r.id === routeId) ? routeId : today[0]?.id ?? "";
  const route = available.find((r) => r.id === activeRouteId);

  const refreshSheet = useCallback(async (id: string) => {
    setLoading(true);
    try {
      const fresh = await loadRouteSheet(id, date);
      writeCachedSheet(fresh);
      setSheet(fresh);
      setMessage("");
    } catch (err) {
      if (!isNetworkError(err)) setMessage(`No se pudo actualizar la hoja: ${errorText(err)}`);
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    if (!activeRouteId) {
      setSheet(null);
      return;
    }
    setSheet(readCachedSheet(activeRouteId, date));
    void refreshSheet(activeRouteId);
  }, [activeRouteId, date, refreshSheet]);

  // Cuando una venta de la cola sube, la base ya la cuenta: se vuelve a bajar la hoja para no depender del teléfono.
  const sentCount = queue.filter((s) => s.status === "sent").length;
  useEffect(() => {
    if (activeRouteId && online) void refreshSheet(activeRouteId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentCount]);

  const persistMarks = useCallback((next: PendingVisitMark[]) => {
    setMarks(next);
    if (!writeVisitMarks(next)) setMessage("El teléfono no tiene lugar para guardar la visita.");
  }, []);

  /** Sube las marcas pendientes en orden. Repetir una marca no duplica nada (la base la reemplaza). */
  const syncMarks = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    let uploaded = false;
    try {
      for (const mark of readVisitMarks()) {
        try {
          await sendVisitMark(mark);
        } catch (err) {
          if (isNetworkError(err)) break;
          setMessage(`No se pudo guardar la visita: ${errorText(err)}`);
        }
        persistMarks(readVisitMarks().filter((m) => m.markedAt !== mark.markedAt || m.customerId !== mark.customerId));
        uploaded = true;
      }
    } finally {
      syncing.current = false;
    }
    if (uploaded && activeRouteId) void refreshSheet(activeRouteId);
  }, [persistMarks, activeRouteId, refreshSheet]);

  useEffect(() => {
    void syncMarks();
    const timer = setInterval(() => void syncMarks(), 30_000);
    window.addEventListener("online", syncMarks);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", syncMarks);
    };
  }, [syncMarks]);

  function mark(customerId: string, status: VisitStatus | null, note = "") {
    if (!activeRouteId) return;
    persistMarks([...readVisitMarks(), { routeId: activeRouteId, customerId, date, status, note: note.trim(), markedAt: new Date().toISOString() }]);
    setNoteFor(null);
    void syncMarks();
  }

  function chooseRoute(id: string) {
    setRouteId(id);
    try {
      localStorage.setItem(CHOSEN_ROUTE_KEY, id);
    } catch {
      // sin lugar
    }
  }

  const stops = sheet ? mergeSheet(sheet, queue, marks) : [];
  const progress = sheetProgress(stops);
  const next = nextStopIndex(stops);
  const pendingMarks = marks.filter((m) => m.routeId === activeRouteId && m.date === date).length;
  const dayName = WEEKDAYS[isoWeekday(date) - 1].long;

  if (available.length === 0) {
    return (
      <section className="panel">
        <h3 style={{ marginTop: 0 }}>Hoja de ruta</h3>
        <p className="muted" style={{ marginBottom: 0 }}>
          {routes.length === 0 && !online
            ? "Hace falta señal una vez para bajar los recorridos."
            : "Este camión no tiene recorridos. El dueño o un administrador los arma en Camiones → Recorridos."}
        </p>
      </section>
    );
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <section className="panel" style={{ display: "grid", gap: 8 }}>
        <label className="muted" style={{ fontSize: 13 }}>
          Recorrido de hoy ({dayName})
          <select value={activeRouteId} onChange={(e) => chooseRoute(e.target.value)} style={{ fontSize: 16, width: "100%", marginTop: 4 }}>
            {!activeRouteId && <option value="">Elegí un recorrido</option>}
            {today.length > 0 && (
              <optgroup label="Hoy">
                {today.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </optgroup>
            )}
            {other.length > 0 && (
              <optgroup label="Otros días">
                {other.map((r) => <option key={r.id} value={r.id}>{r.name} ({formatWeekdays(r.weekdays)})</option>)}
              </optgroup>
            )}
          </select>
        </label>
        {route?.notes && <span style={{ fontSize: 14 }}>📝 {route.notes}</span>}
        {sheet && (
          <>
            <div aria-label="Avance del recorrido" style={{ height: 10, background: "var(--border, #e5e7eb)", borderRadius: 5, overflow: "hidden" }}>
              <div style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`, height: "100%", background: "#1a7f37" }} />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, fontSize: 14 }}>
              <strong>{progress.done} de {progress.total} paradas</strong>
              <span>Vendido {money(progress.sold)} · Cobrado {money(progress.paid)}</span>
            </div>
            {(progress.notHome > 0 || progress.refused > 0) && (
              <span className="muted" style={{ fontSize: 13 }}>
                {progress.notHome > 0 ? `${progress.notHome} no estaba${progress.notHome === 1 ? "" : "n"}` : ""}
                {progress.notHome > 0 && progress.refused > 0 ? " · " : ""}
                {progress.refused > 0 ? `${progress.refused} no quis${progress.refused === 1 ? "o" : "ieron"}` : ""}
              </span>
            )}
          </>
        )}
        {pendingMarks > 0 && <span style={{ color: "#b35900", fontSize: 13 }}>{pendingMarks} visita(s) sin subir: se suben solas con señal.</span>}
        {!sheet && <p className="muted" style={{ margin: 0 }}>{loading ? "Bajando la hoja…" : "Hace falta señal una vez para bajar la hoja de hoy."}</p>}
        {sheet && (
          <span className="muted" style={{ fontSize: 12 }}>
            Hoja de las {new Date(sheet.loadedAt).toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false })}{" "}
            <button className="link-button" disabled={loading || !online} onClick={() => void refreshSheet(activeRouteId)}>{loading ? "actualizando…" : "actualizar"}</button>
          </span>
        )}
        {message && <p style={{ color: "#b42318", margin: 0 }}>{message}</p>}
      </section>

      {sheet && stops.length === 0 && <p className="muted">Este recorrido no tiene clientes cargados.</p>}
      {sheet && next === -1 && stops.length > 0 && (
        <section className="panel" style={{ background: "#ecfdf3" }}>
          <strong>¡Recorrido terminado!</strong> Al volver, el camión se rinde en Camiones.
        </section>
      )}

      {stops.map((s, i) => (
        <StopCard
          key={s.customerId}
          stop={s}
          index={i}
          isNext={i === next}
          noteFor={noteFor?.customerId === s.customerId ? noteFor : null}
          onSell={() => onSell(s.customerId)}
          onAskNote={(status) => setNoteFor({ customerId: s.customerId, status, note: "" })}
          onNoteChange={(note) => setNoteFor((n) => (n ? { ...n, note } : n))}
          onConfirm={() => noteFor && mark(s.customerId, noteFor.status, noteFor.note)}
          onCancelNote={() => setNoteFor(null)}
          onUndo={() => mark(s.customerId, null)}
        />
      ))}
    </div>
  );
}

function StopCard(props: {
  stop: SheetStop;
  index: number;
  isNext: boolean;
  noteFor: { status: VisitStatus; note: string } | null;
  onSell: () => void;
  onAskNote: (status: VisitStatus) => void;
  onNoteChange: (note: string) => void;
  onConfirm: () => void;
  onCancelNote: () => void;
  onUndo: () => void;
}) {
  const { stop: s, index, isNext, noteFor } = props;
  const done = stopDone(s);
  const maps = mapsLink(s.address, s.locality);
  const tone = s.sold > 0 ? "#1a7f37" : s.status === "no_estaba" || s.status === "no_quiso" ? "#b35900" : undefined;
  return (
    <section
      className="panel"
      aria-current={isNext ? "step" : undefined}
      style={{ display: "grid", gap: 6, borderLeft: `5px solid ${isNext ? "#1f6feb" : tone ?? "transparent"}`, opacity: done && !isNext ? 0.75 : 1 }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
        <b style={{ fontSize: 17 }}>{index + 1}. {s.name}</b>
        <span style={{ whiteSpace: "nowrap" }}>Debe {money(s.balance)}</span>
      </div>
      {(s.address || s.locality) && (
        <div style={{ fontSize: 14 }}>
          📍 {maps ? <a href={maps} target="_blank" rel="noreferrer">{[s.address, s.locality].filter(Boolean).join(", ")}</a> : s.locality}
        </div>
      )}
      {s.notes && <div className="muted" style={{ fontSize: 13 }}>📝 {s.notes}</div>}
      {s.sold > 0 && <div style={{ color: "#1a7f37", fontSize: 14 }}>✔ Vendido {money(s.sold)}{s.paid > 0 ? ` · cobró ${money(s.paid)}` : " · a cuenta"}</div>}
      {s.status && s.status !== "visitado" && (
        <div style={{ color: "#b35900", fontSize: 14 }}>
          {VISIT_LABELS[s.status]}{s.visitNote ? `: ${s.visitNote}` : ""}{" "}
          <button className="link-button" onClick={props.onUndo}>deshacer</button>
        </div>
      )}
      {s.status === "visitado" && s.sold === 0 && (
        <div style={{ color: "#1a7f37", fontSize: 14 }}>✔ Visitado <button className="link-button" onClick={props.onUndo}>deshacer</button></div>
      )}

      {noteFor ? (
        <div style={{ display: "grid", gap: 6 }}>
          <input
            autoFocus
            placeholder={`${VISIT_LABELS[noteFor.status]}: ¿algo para anotar? (opcional)`}
            value={noteFor.note}
            onChange={(e) => props.onNoteChange(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && props.onConfirm()}
            style={{ fontSize: 16 }}
          />
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={props.onConfirm}>Guardar</button>
            <button className="secondary" onClick={props.onCancelNote}>Cancelar</button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button onClick={props.onSell} style={{ flex: "1 1 120px", fontSize: 16, padding: "10px 12px" }}>{s.sold > 0 ? "Vender otra vez" : "Vender"}</button>
          {s.sold === 0 && !s.status && (
            <>
              <button className="secondary" onClick={() => props.onAskNote("no_estaba")} style={{ fontSize: 15 }}>No estaba</button>
              <button className="secondary" onClick={() => props.onAskNote("no_quiso")} style={{ fontSize: 15 }}>No quiso</button>
            </>
          )}
          {s.phone && (
            <a className="button-like secondary" href={`tel:${s.phone}`} style={{ fontSize: 15, padding: "8px 12px", textDecoration: "none" }} aria-label={`Llamar a ${s.name}`}>
              📞
            </a>
          )}
        </div>
      )}
    </section>
  );
}
