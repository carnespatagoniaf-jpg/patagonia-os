import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { costAlerts, parseTarget, priceRows, suggestedPrice, targetFor, type CostAlert, type PriceCheckRow, type PriceRow, type ProfitTarget } from "./pricing-logic";
import { loadCategories, loadLastCarcass, loadPriceCheck, loadTargets, saveTarget, type LastCarcass } from "./pricing-service";
import { Help, Loading, dmy, money, pctText } from "./ui-bits";

// Reportes → Precios (etapa 2, 2026-12-06): lo que te cuesta cada corte, el precio sugerido con el margen
// que querés ganar y lo que subió de costo sin que cambies el precio. Solo dueño/admin.

interface Data {
  rows: PriceCheckRow[];
  targets: ProfitTarget[];
  categories: { id: string; name: string }[];
  carcass: LastCarcass | null;
}

const perUnit = (unit: string) => (unit === "kg" ? "el kg" : "c/u");

/** Casillero de margen: guarda al salir o con Enter. Vacío = sacarlo. */
function TargetInput({ value, placeholder, hint, onSave }: { value: number | null; placeholder?: string; hint?: string; onSave: (v: number | null) => Promise<void> }) {
  const [text, setText] = useState(value === null ? "" : String(value).replace(".", ","));
  const [state, setState] = useState<"" | "saving" | "saved" | "error">("");
  useEffect(() => setText(value === null ? "" : String(value).replace(".", ",")), [value]);
  const commit = async () => {
    const v = parseTarget(text);
    if (Number.isNaN(v)) return setState("error");
    if (v === value) return;
    setState("saving");
    try {
      await onSave(v);
      setState("saved");
    } catch {
      setState("error");
    }
  };
  return (
    <span className="ov-target-input">
      <input inputMode="decimal" value={text} placeholder={placeholder} onChange={(e) => { setText(e.target.value); setState(""); }} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} aria-label="Margen que querés ganar" /> %
      <small className={state === "error" ? "num-negative" : "muted"}>{state === "saving" ? "Guardando…" : state === "saved" ? "Guardado" : state === "error" ? "Entre 0 y 500" : value === null && text.trim() === "" ? hint ?? "" : ""}</small>
    </span>
  );
}

function PriceTable({ rows, showCategory }: { rows: PriceRow[]; showCategory: boolean }) {
  return (
    <div className="table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            <th>Producto</th>
            <th className="num">Te cuesta</th>
            <th className="num">Lo vendés a</th>
            <th className="num">Margen hoy</th>
            <th className="num hide-sm">Querés</th>
            <th className="num">Precio sugerido</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.productId}>
              <td><b>{r.name}</b>{showCategory && r.categoryName && <div className="cell-sub">{r.categoryName}</div>}</td>
              <td className="num">
                {r.cost ? money(r.cost) : "—"}
                <div className="cell-sub">{r.carcassDate ? `desposte ${dmy(r.carcassDate)}` : r.buyNow ? `última compra ${money(r.buyNow)}` : r.cost ? perUnit(r.unit) : "sin costo"}</div>
              </td>
              <td className="num">{r.price ? money(r.price) : "—"}</td>
              <td className="num">
                {r.margin === null ? <span className="ov-change flat">—</span> : <span className={`ov-change ${r.status === "ok" ? "good" : r.margin >= 0 ? "flat" : "bad"}`}>{pctText(r.margin)}</span>}
              </td>
              <td className="num hide-sm muted">{r.target === null ? "—" : pctText(r.target)}</td>
              <td className="num">
                {r.status === "bajo" ? (
                  <><b className="ov-suggest">{money(r.suggested!)}</b><div className="cell-sub">+ {money(r.gap!)}</div></>
                ) : r.status === "ok" ? (
                  <span className="muted">ya está bien</span>
                ) : r.status === "sin_margen" ? (
                  <span className="muted">cargá el margen</span>
                ) : (
                  <span className="muted">falta el costo</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AlertsPanel({ alerts, rows }: { alerts: CostAlert[]; rows: Map<string, PriceRow> }) {
  return (
    <section className="panel">
      <div className="panel-title">
        <h2>Subió el costo y el precio quedó igual</h2>
        <Help text="Productos que te salen 5% o más caros que cuando les pusiste el precio: por el costo cargado (desposte, a mano) o porque la última compra al proveedor fue más cara. Si ya cambiaste el precio después, no aparecen." />
      </div>
      {alerts.length === 0 ? (
        <div className="ov-note good"><CheckCircle2 size={16} /> Ningún producto subió de costo sin que le cambies el precio.</div>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead><tr><th>Producto</th><th className="num">Antes</th><th className="num">Ahora</th><th className="num">Subió</th><th className="num">Tu precio</th><th className="num">Te deja hoy</th><th className="num hide-sm">Sugerido</th></tr></thead>
            <tbody>
              {alerts.map((a) => {
                const r = rows.get(a.productId);
                const suggested = r?.target != null ? suggestedPrice(a.to, r.target) : null;
                return (
                  <tr key={a.productId}>
                    <td><b>{a.name}</b><div className="cell-sub">{a.source === "compra" ? "la última compra" : "el costo"}{a.since ? ` del ${dmy(a.since)}` : ""}</div></td>
                    <td className="num">{money(a.from)}</td>
                    <td className="num">{money(a.to)}</td>
                    <td className="num"><span className="ov-change bad">↑ {pctText(a.risePct)}</span></td>
                    <td className="num">{a.price ? money(a.price) : "—"}</td>
                    <td className="num">{a.marginNow === null ? "—" : <span className={`ov-change ${a.marginNow < 0 ? "bad" : "flat"}`}>{pctText(a.marginNow)}</span>}</td>
                    <td className="num hide-sm">{suggested && a.price && suggested > a.price ? <b className="ov-suggest">{money(suggested)}</b> : <span className="muted">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function PricesTab({ branchId }: { branchId: string | null }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"bajo" | "todos">("bajo");
  const [search, setSearch] = useState("");

  useEffect(() => {
    let cancelled = false;
    setError(null);
    Promise.all([loadPriceCheck(), loadTargets(), loadCategories(), loadLastCarcass(branchId).catch(() => null)])
      .then(([rows, targets, categories, carcass]) => !cancelled && setData({ rows, targets, categories, carcass }))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "No se pudieron cargar los precios."));
    return () => {
      cancelled = true;
    };
  }, [branchId]);

  const rows = useMemo(() => (data ? priceRows(data.rows, data.targets) : []), [data]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.productId, r])), [rows]);
  const alerts = useMemo(() => (data ? costAlerts(data.rows) : []), [data]);

  if (error) return <div className="message warning">{error}</div>;
  if (!data) return <Loading />;

  const save = async (categoryId: string | null, margin: number | null) => {
    await saveTarget(categoryId, margin);
    setData((d) => d && { ...d, targets: [...d.targets.filter((t) => t.categoryId !== categoryId), ...(margin === null ? [] : [{ categoryId, margin }])] });
  };
  const general = targetFor(null, data.targets);
  const usedCategories = new Set(data.rows.map((r) => r.categoryId).filter(Boolean));
  const categories = data.categories.filter((c) => usedCategories.has(c.id));

  const carcassIds = new Set(data.carcass?.productIds ?? []);
  const cuts = rows.filter((r) => carcassIds.has(r.productId) && r.cost);
  const term = search.trim().toLowerCase();
  const others = rows
    .filter((r) => !carcassIds.has(r.productId) || !r.cost)
    .filter((r) => (filter === "bajo" ? r.status === "bajo" : true))
    .filter((r) => !term || r.name.toLowerCase().includes(term) || (r.code ?? "").toLowerCase() === term);
  const lowCount = rows.filter((r) => r.status === "bajo").length;
  const noCost = rows.filter((r) => r.status === "sin_costo").length;
  const c = data.carcass;
  const cutsLow = cuts.filter((r) => r.margin !== null && r.margin < 0);

  return (
    <>
      <section className="panel">
        <div className="panel-title">
          <h2>Lo que querés ganar</h2>
          <Help text="El margen sobre el costo, como en Stock: si un corte te cuesta $6.000 y querés ganar 35%, lo vendés a $8.100. Cargá uno general y, si querés, uno distinto por categoría. El precio sugerido se redondea para arriba a $100." />
        </div>
        <div className="ov-targets">
          <label className="ov-stat ov-target">
            <span>General (todas las categorías)</span>
            <TargetInput value={general} onSave={(v) => save(null, v)} />
          </label>
          {categories.map((cat) => {
            const own = data.targets.find((t) => t.categoryId === cat.id)?.margin ?? null;
            return (
              <label key={cat.id} className="ov-stat">
                <span>{cat.name}</span>
                <TargetInput value={own} placeholder={general === null ? "" : String(general).replace(".", ",")} hint={general === null ? "" : "usa el general"} onSave={(v) => save(cat.id, v)} />
              </label>
            );
          })}
        </div>
        {general === null && data.targets.length === 0 && <div className="ov-note warn"><AlertTriangle size={16} /> Cargá cuánto querés ganar para ver el precio sugerido de cada producto.</div>}
      </section>

      <AlertsPanel alerts={alerts} rows={byId} />

      {c && cuts.length > 0 && (
        <section className="panel">
          <div className="panel-title">
            <h2>Media res: lo que te cuesta de verdad cada corte</h2>
            <Help text="Lo que pagaste por la res repartido entre los cortes que salieron, descontando hueso, grasa y merma (Despiece → Actualizar costos en Stock). Al lado, el precio para ganar lo que querés. Si el costo se reparte según lo que vale cada corte, subir todos los cortes juntos sube el margen parejo." />
          </div>
          <div className="ov-despiece-head">
            <div className="ov-stat"><span>Último desposte</span><b>{dmy(c.date)}</b><small>{c.weight.toLocaleString("es-AR", { maximumFractionDigits: 1 })} kg</small></div>
            <div className="ov-stat"><span>Pagaste</span><b>{money(c.paid)}</b><small>{c.weight > 0 ? `${money(c.paid / c.weight)} el kg` : ""}</small></div>
            <div className="ov-stat">
              <span>Salió en cortes</span>
              <b>{c.cutsWeight.toLocaleString("es-AR", { maximumFractionDigits: 1 })} kg</b>
              <small>{c.weight > c.cutsWeight ? `hueso, grasa y merma: ${(c.weight - c.cutsWeight).toLocaleString("es-AR", { maximumFractionDigits: 1 })} kg (${pctText(((c.weight - c.cutsWeight) / c.weight) * 100)})` : ""}</small>
            </div>
          </div>
          <PriceTable rows={cuts} showCategory={false} />
          {cutsLow.length > 0 && (
            <div className="ov-note warn"><AlertTriangle size={16} /> {cutsLow.length === 1 ? <>El <b>{cutsLow[0].name}</b> lo vendés por debajo de lo que te cuesta.</> : <>{cutsLow.length} cortes los vendés por debajo de lo que te cuestan.</>}</div>
          )}
        </section>
      )}

      <section className="panel">
        <div className="panel-title">
          <h2>{c && cuts.length > 0 ? "Los demás productos" : "Precio sugerido"}</h2>
          <Help text="Con el costo cargado en Stock y el margen que querés ganar. Los precios se cambian en Stock." />
        </div>
        <div className="ov-filters" style={{ marginBottom: 10 }}>
          <div className="ws-chips">
            <button className={filter === "bajo" ? "ws-chip active" : "ws-chip"} onClick={() => setFilter("bajo")}>Para subir ({lowCount})</button>
            <button className={filter === "todos" ? "ws-chip active" : "ws-chip"} onClick={() => setFilter("todos")}>Todos ({rows.length})</button>
          </div>
          <input type="search" placeholder="Buscar producto" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar producto" />
        </div>
        {others.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>{filter === "bajo" ? "Ningún producto está por debajo del margen que querés." : "No hay productos."}</p>
        ) : (
          <PriceTable rows={others.slice(0, 200)} showCategory />
        )}
        {noCost > 0 && <div className="ov-note warn"><AlertTriangle size={16} /> {noCost === 1 ? "1 producto no tiene" : `${noCost} productos no tienen`} costo o precio cargado: se cargan en Stock.</div>}
      </section>
    </>
  );
}
