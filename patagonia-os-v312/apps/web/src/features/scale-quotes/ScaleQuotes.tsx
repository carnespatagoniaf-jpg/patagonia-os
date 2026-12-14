// Presupuestos de balanzas (migración 296): lo usa quien vende balanzas (Laura) y el admin en el panel (pestaña
// Balanzas). Dos partes: los presupuestos con su seguimiento y la lista de precios que se carga una vez.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import "./scale-quotes.css";
import { Download, FileText, MessageCircle, Pencil, Plus, Save, Tag, Trash2, TrendingUp, Users } from "lucide-react";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Kpi, Modal, Select, Tabs, Textarea, useConfirm, type Tone } from "../admin/ui/components";
import { DataTable, type Column, type TableFilter } from "../admin/ui/DataTable";
import { parseAmount } from "../../lib/money";
import {
  draftProblems, emptyDraft, estimatedCost, formatDate, formatIsoDate, formatMoney, monthLabel, salesMonths, salesReport, todayIso, itemFromPriceList, lineTotal, needsFollowUp, QUOTE_STATUS_LABEL, QUOTE_STATUSES, quoteMessage,
  quoteNumberLabel, quoteSummary, quoteTotal, subtotal, validUntil, waNumber, whatsappUrl,
  type PriceListItem, type Quote, type QuoteDraft, type QuoteStatus
} from "./scale-quotes";
import {
  deletePriceItem, deleteQuote, listItemCosts, listPriceList, listQuoteCosts, listQuotes, mySellerInfo, savePriceItem, saveQuote, setItemCost, setQuoteCost, setQuoteStatus
} from "./scale-quotes-service";
import { buildQuotePdf, quoteFileName } from "./scale-quote-pdf";
import { SellersCard } from "./SellersCard";
import { useAuth } from "../auth/AuthProvider";

const STATUS_TONE: Record<QuoteStatus, Tone> = { borrador: "neutral", enviado: "info", aceptado: "warn", vendido: "ok", perdido: "danger" };

type Section = "presupuestos" | "ventas" | "precios" | "vendedoras";

/** Precio para mostrar en un campo ("950.000"); vacío si no hay. */
const moneyText = (n: number) => (n > 0 ? n.toLocaleString("es-AR", { maximumFractionDigits: 2 }) : "");

/** Número escrito como lo escribe la gente ("850.000", "850000,50"); vacío o mal escrito = 0. */
const num = (raw: string) => {
  const n = parseAmount(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function ScaleQuotes() {
  // El admin de plataforma (panel) además da de alta a quien vende balanzas.
  const { isPlatformAdmin } = useAuth();
  const [section, setSection] = useState<Section>("presupuestos");
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [prices, setPrices] = useState<PriceListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [seller, setSeller] = useState<{ fullName: string } | null>(null);
  const [editing, setEditing] = useState<{ draft: QuoteDraft; id?: string; status?: QuoteStatus } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // Costos y ganancia (297): solo el admin. Quien vende balanzas no los ve.
  const [itemCosts, setItemCosts] = useState<Record<string, number>>({});
  const [quoteCosts, setQuoteCosts] = useState<Record<string, number>>({});

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [q, p, ic, qc] = await Promise.all([
        listQuotes(), listPriceList(),
        isPlatformAdmin ? listItemCosts() : Promise.resolve({}), isPlatformAdmin ? listQuoteCosts() : Promise.resolve({})
      ]);
      setQuotes(q);
      setPrices(p);
      setItemCosts(ic);
      setQuoteCosts(qc);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron leer los presupuestos.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useEffect(() => {
    void reload();
    void mySellerInfo().then(setSeller).catch(() => setSeller(null));
  }, [reload]);

  const open = openId ? quotes.find((q) => q.id === openId) ?? null : null;
  const summary = useMemo(() => quoteSummary(quotes), [quotes]);
  const toCall = quotes.filter((q) => needsFollowUp(q)).length;
  const missingPrices = prices.filter((p) => p.active && p.price <= 0).length;

  return (
    <div className="sq">
      <Tabs
        value={section}
        onChange={setSection}
        tabs={[
          { key: "presupuestos", label: "Presupuestos", icon: FileText, count: toCall || undefined },
          ...(isPlatformAdmin ? [{ key: "ventas" as const, label: "Ventas y ganancia", icon: TrendingUp }] : []),
          { key: "precios", label: "Lista de precios", icon: Tag, count: missingPrices || undefined },
          ...(isPlatformAdmin ? [{ key: "vendedoras" as const, label: "Vendedoras", icon: Users }] : [])
        ]}
      />
      {error && <Alert tone="danger" onClose={() => setError("")}>{error}</Alert>}
      {notice && <Alert tone="ok" onClose={() => setNotice("")}>{notice}</Alert>}

      {section === "presupuestos" && (
        <>
          <div className="pa-kpis">
            <Kpi label="Para llamar" value={toCall} hint="Enviados hace más de 3 días sin respuesta" />
            <Kpi label="Abiertos" value={formatMoney(summary.openAmount)} hint={`${summary.byStatus.enviado + summary.byStatus.aceptado} presupuestos enviados o aceptados`} />
            <Kpi label="Vendido" value={formatMoney(summary.soldAmount)} hint={`${summary.byStatus.vendido} presupuestos`} />
            <Kpi label="Se cierran" value={summary.closeRate === null ? "—" : `${Math.round(summary.closeRate * 100)}%`} hint="Vendidos sobre vendidos + perdidos" />
          </div>
          {missingPrices > 0 && (
            <Alert tone="warn" title="Faltan precios" action={<Button size="sm" variant="secondary" onClick={() => setSection("precios")}>Cargar precios</Button>}>
              {missingPrices === 1 ? "Hay una balanza" : `Hay ${missingPrices} balanzas`} de la lista sin precio. Podés escribirlo en cada presupuesto, pero conviene cargarlo una vez.
            </Alert>
          )}
          <QuotesTable
            quotes={quotes}
            loading={loading}
            onOpen={(q) => setOpenId(q.id)}
            toolbar={<Button icon={Plus} onClick={() => setEditing({ draft: emptyDraft() })}>Nuevo presupuesto</Button>}
          />
        </>
      )}

      {section === "ventas" && isPlatformAdmin && <SalesView quotes={quotes} costs={quoteCosts} onOpen={(q) => setOpenId(q.id)} />}
      {section === "precios" && <PriceListEditor prices={prices} costs={isPlatformAdmin ? itemCosts : null} onChanged={reload} onError={setError} />}
      {section === "vendedoras" && isPlatformAdmin && <SellersCard onError={setError} />}

      {editing && (
        <QuoteEditor
          initial={editing.draft}
          quoteId={editing.id}
          currentStatus={editing.status}
          prices={prices.filter((p) => p.active)}
          onClose={() => setEditing(null)}
          onSaved={async (q, sent) => {
            setEditing(null);
            await reload();
            if (sent) {
              await sendQuote(q, seller?.fullName);
              setNotice(`Presupuesto ${quoteNumberLabel(q.number)} guardado. Se bajó el PDF: adjuntalo en el chat de WhatsApp que se abrió.`);
            } else {
              setNotice(`Borrador ${quoteNumberLabel(q.number)} guardado.`);
            }
          }}
        />
      )}

      {open && (
        <QuoteDetail
          quote={open}
          sellerName={seller?.fullName}
          cost={isPlatformAdmin ? { saved: open.id in quoteCosts ? quoteCosts[open.id] : null, estimated: estimatedCost(open.items, prices, itemCosts) } : null}
          onClose={() => setOpenId(null)}
          onEdit={() => {
            setOpenId(null);
            setEditing({ id: open.id, status: open.status, draft: { ...open, items: open.items.map((it) => ({ ...it })) } });
          }}
          onChanged={async (msg) => {
            await reload();
            if (msg) setNotice(msg);
          }}
          onDeleted={async () => {
            setOpenId(null);
            await reload();
          }}
          onError={setError}
        />
      )}
    </div>
  );
}

/** Baja el PDF y abre WhatsApp con el mensaje (el PDF se adjunta a mano: WhatsApp no deja mandarlo solo). */
async function sendQuote(q: Quote, sellerName?: string) {
  const blob = await buildQuotePdf(q, sellerName);
  downloadBlob(blob, quoteFileName(q));
  if (waNumber(q.customerPhone)) window.open(whatsappUrl(q.customerPhone, quoteMessage(q, sellerName)), "_blank", "noopener");
}

function QuotesTable({ quotes, loading, onOpen, toolbar }: { quotes: Quote[]; loading: boolean; onOpen: (q: Quote) => void; toolbar: ReactNode }) {
  const columns: Column<Quote>[] = [
    { key: "number", header: "N.º", render: (q) => quoteNumberLabel(q.number), sortValue: (q) => q.number, firstDir: "desc" },
    {
      key: "customer", header: "Cliente", main: true,
      render: (q) => (
        <div>
          <strong>{q.customerName}</strong>
          {(q.customerBusiness || q.customerLocality) && <div className="pa-muted">{[q.customerBusiness, q.customerLocality].filter(Boolean).join(" · ")}</div>}
        </div>
      ),
      sortValue: (q) => q.customerName.toLowerCase(), csvValue: (q) => q.customerName
    },
    { key: "items", header: "Balanzas", hideOn: "sm", render: (q) => q.items.map((it) => `${it.qty} × ${it.model}`).join(", "), csvValue: (q) => q.items.map((it) => `${it.qty} x ${it.model}`).join(", ") },
    { key: "total", header: "Total", align: "right", render: (q) => formatMoney(q.total), sortValue: (q) => q.total, csvValue: (q) => q.total },
    {
      key: "status", header: "Estado",
      render: (q) => (
        <div className="pa-row">
          <Badge tone={STATUS_TONE[q.status]}>{QUOTE_STATUS_LABEL[q.status]}</Badge>
          {needsFollowUp(q) && <Badge tone="warn">Llamar</Badge>}
        </div>
      ),
      sortValue: (q) => QUOTE_STATUSES.indexOf(q.status), csvValue: (q) => QUOTE_STATUS_LABEL[q.status]
    },
    { key: "date", header: "Fecha", hideOn: "md", render: (q) => formatDate(q.createdAt), sortValue: (q) => q.createdAt, firstDir: "desc", csvValue: (q) => formatDate(q.createdAt) }
  ];
  const filters: TableFilter<Quote>[] = [
    { key: "llamar", label: "Para llamar", test: (q) => needsFollowUp(q) },
    ...QUOTE_STATUSES.map((s) => ({ key: s, label: QUOTE_STATUS_LABEL[s], test: (q: Quote) => q.status === s }))
  ];
  return (
    <DataTable
      rows={quotes}
      columns={columns}
      rowKey={(q) => q.id}
      loading={loading}
      searchText={(q) => [q.customerName, q.customerBusiness, q.customerLocality, q.customerPhone, String(q.number), ...q.items.map((it) => it.model)].join(" ")}
      searchPlaceholder="Buscar por cliente, teléfono, N.º o balanza…"
      filters={filters}
      defaultSort={{ key: "number", dir: "desc" }}
      exportName="presupuestos-balanzas"
      onRowClick={onOpen}
      emptyTitle="Todavía no hay presupuestos"
      emptyText="Tocá «Nuevo presupuesto» para armar el primero."
      toolbar={toolbar}
    />
  );
}

function QuoteEditor({ initial, quoteId, currentStatus, prices, onClose, onSaved }: {
  initial: QuoteDraft;
  quoteId?: string;
  /** Al editar uno aceptado, vendido o perdido, el estado no vuelve atrás. */
  currentStatus?: QuoteStatus;
  prices: PriceListItem[];
  onClose: () => void;
  onSaved: (q: Quote, sent: boolean) => Promise<void>;
}) {
  const [d, setD] = useState<QuoteDraft>(initial);
  // Los importes se escriben como texto ("850.000") y se pasan a número al guardar.
  const [priceText, setPriceText] = useState<string[]>(initial.items.map((it) => moneyText(it.unitPrice)));
  const [discountText, setDiscountText] = useState(moneyText(initial.discount));
  const [saving, setSaving] = useState<"" | "draft" | "send">("");
  const [err, setErr] = useState("");
  const [tried, setTried] = useState(false);

  const draft: QuoteDraft = { ...d, items: d.items.map((it, i) => ({ ...it, unitPrice: num(priceText[i] ?? "") })), discount: num(discountText) };
  const problems = draftProblems(draft);
  const set = (patch: Partial<QuoteDraft>) => setD((x) => ({ ...x, ...patch }));
  const setItem = (i: number, patch: Partial<QuoteDraft["items"][number]>) => setD((x) => ({ ...x, items: x.items.map((it, k) => (k === i ? { ...it, ...patch } : it)) }));

  const addFromList = (id: string) => {
    const p = prices.find((x) => x.id === id);
    if (!p) return;
    setD((x) => ({ ...x, items: [...x.items, itemFromPriceList(p)] }));
    setPriceText((t) => [...t, moneyText(p.price)]);
  };
  const addBlank = () => {
    setD((x) => ({ ...x, items: [...x.items, { model: "", description: "", qty: 1, unitPrice: 0 }] }));
    setPriceText((t) => [...t, ""]);
  };
  const removeItem = (i: number) => {
    setD((x) => ({ ...x, items: x.items.filter((_, k) => k !== i) }));
    setPriceText((t) => t.filter((_, k) => k !== i));
  };

  const save = async (status: QuoteStatus, kind: "draft" | "send") => {
    setTried(true);
    if (kind === "send" && problems.length) return;
    if (kind === "draft" && !draft.customerName.trim()) return;
    setSaving(kind);
    setErr("");
    try {
      const keep = currentStatus && currentStatus !== "borrador" && currentStatus !== "enviado";
      const q = await saveQuote(draft, keep ? currentStatus : status, quoteId);
      await onSaved(q, kind === "send");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setSaving("");
    }
  };

  const phoneOk = !draft.customerPhone.trim() || waNumber(draft.customerPhone) !== "";

  return (
    <Modal
      open
      size="lg"
      title={quoteId ? "Editar presupuesto" : "Nuevo presupuesto"}
      onClose={onClose}
      footer={
        <div className="pa-row-between" style={{ width: "100%" }}>
          <strong>Total: {formatMoney(quoteTotal(draft))}</strong>
          <div className="pa-row">
            <Button variant="secondary" icon={Save} loading={saving === "draft"} disabled={!!saving} onClick={() => void save("borrador", "draft")}>Guardar borrador</Button>
            <Button icon={MessageCircle} loading={saving === "send"} disabled={!!saving} onClick={() => void save("enviado", "send")}>Guardar y mandar</Button>
          </div>
        </div>
      }
    >
      <div className="sq-form">
        {err && <Alert tone="danger">{err}</Alert>}
        {tried && problems.length > 0 && <Alert tone="warn" title="Para mandarlo falta:">{problems.join(" ")}</Alert>}

        <section className="pa-section">
          <h3 className="pa-section-title">Cliente</h3>
          <div className="sq-grid">
            <Field label="Nombre *">{(id) => <Input id={id} value={d.customerName} onChange={(e) => set({ customerName: e.target.value })} placeholder="Juan Pérez" />}</Field>
            <Field label="Negocio">{(id) => <Input id={id} value={d.customerBusiness} onChange={(e) => set({ customerBusiness: e.target.value })} placeholder="Carnicería Don Juan" />}</Field>
            <Field label="Celular (WhatsApp)" error={phoneOk ? undefined : "No parece un celular: con característica, ej. 11 5555-5555"}>
              {(id, note) => <Input id={id} aria-describedby={note} value={d.customerPhone} onChange={(e) => set({ customerPhone: e.target.value })} placeholder="11 5555-5555" inputMode="tel" />}
            </Field>
            <Field label="Localidad">{(id) => <Input id={id} value={d.customerLocality} onChange={(e) => set({ customerLocality: e.target.value })} placeholder="Haedo" />}</Field>
          </div>
        </section>

        <section className="pa-section">
          <div className="pa-row-between">
            <h3 className="pa-section-title">Balanzas</h3>
            <div className="pa-row">
              <Select aria-label="Agregar balanza de la lista" value="" onChange={(e) => addFromList(e.target.value)}>
                <option value="">+ Agregar de la lista…</option>
                {prices.map((p) => <option key={p.id} value={p.id}>{p.model}{p.price > 0 ? ` — ${formatMoney(p.price)}` : " — sin precio"}</option>)}
              </Select>
              <Button size="sm" variant="ghost" icon={Plus} onClick={addBlank}>Otra</Button>
            </div>
          </div>
          {d.items.length === 0 && <p className="pa-muted">Elegí una balanza de la lista para empezar.</p>}
          {d.items.map((it, i) => (
            <div key={i} className="sq-item">
              <Field label="Modelo">{(id) => <Input id={id} value={it.model} onChange={(e) => setItem(i, { model: e.target.value })} />}</Field>
              <Field label="Detalle">{(id) => <Input id={id} value={it.description} onChange={(e) => setItem(i, { description: e.target.value })} />}</Field>
              <Field label="Cant.">{(id) => <Input id={id} type="number" min={1} step={1} value={it.qty || ""} onChange={(e) => setItem(i, { qty: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />}</Field>
              <Field label="Precio c/u">{(id) => <Input id={id} inputMode="decimal" value={priceText[i] ?? ""} onChange={(e) => setPriceText((t) => t.map((v, k) => (k === i ? e.target.value : v)))} placeholder="0" />}</Field>
              <div className="sq-item-total">
                <span className="pa-muted">Subtotal</span>
                <strong>{formatMoney(lineTotal(draft.items[i]))}</strong>
              </div>
              <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Quitar ${it.model || "línea"}`} onClick={() => removeItem(i)} />
            </div>
          ))}
        </section>

        <section className="pa-section">
          <h3 className="pa-section-title">Condiciones</h3>
          <div className="sq-grid">
            <Field label="Descuento ($)" hint={draft.items.length ? `Subtotal ${formatMoney(subtotal(draft.items))}` : undefined}>
              {(id, note) => <Input id={id} aria-describedby={note} inputMode="decimal" value={discountText} onChange={(e) => setDiscountText(e.target.value)} placeholder="0" />}
            </Field>
            <Field label="Válido por (días)">{(id) => <Input id={id} type="number" min={1} max={90} value={d.validDays || ""} onChange={(e) => set({ validDays: Math.round(Number(e.target.value) || 0) })} />}</Field>
          </div>
          <Field label="Observaciones" hint="Sale en el PDF: forma de pago, entrega, lo que haga falta.">
            {(id, note) => <Textarea id={id} aria-describedby={note} rows={3} value={d.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Ej.: entrega en 48 h. Transferencia o efectivo." />}
          </Field>
        </section>

        <p className="pa-muted">«Guardar y mandar» baja el PDF y abre WhatsApp con el mensaje listo: adjuntá el PDF en ese chat.</p>
      </div>
    </Modal>
  );
}

function QuoteDetail({ quote, sellerName, cost, onClose, onEdit, onChanged, onDeleted, onError }: {
  quote: Quote;
  sellerName?: string;
  /** Solo el admin: costo guardado de la venta y el que da la lista de hoy. */
  cost: { saved: number | null; estimated: number } | null;
  onClose: () => void;
  onEdit: () => void;
  onChanged: (msg?: string) => Promise<void>;
  onDeleted: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [status, setStatus] = useState<QuoteStatus>(quote.status);
  const [note, setNote] = useState(quote.statusNote);
  const [soldAt, setSoldAt] = useState(quote.soldAt ?? todayIso());
  const [costText, setCostText] = useState(cost ? moneyText(cost.saved ?? cost.estimated) : "");
  const [busy, setBusy] = useState<"" | "status" | "pdf" | "send" | "delete" | "cost">("");
  const [ask, confirmDialog] = useConfirm();
  const changed = status !== quote.status || note.trim() !== quote.statusNote || (status === "vendido" && soldAt !== (quote.soldAt ?? ""));
  const costValue = num(costText);
  const profit = quote.total - (cost ? (cost.saved ?? cost.estimated) : 0);

  const run = async (kind: typeof busy, fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      onError(e instanceof Error ? e.message : "No se pudo.");
    } finally {
      setBusy("");
    }
  };

  return (
    <Modal
      open
      size="lg"
      title={`Presupuesto ${quoteNumberLabel(quote.number)}`}
      onClose={onClose}
      headerExtra={<Badge tone={STATUS_TONE[quote.status]}>{QUOTE_STATUS_LABEL[quote.status]}</Badge>}
      footer={
        <div className="pa-row-between" style={{ width: "100%" }}>
          <Button variant="danger" icon={Trash2} loading={busy === "delete"} disabled={!!busy} onClick={() => void (async () => {
            if (!(await ask({ title: "¿Borrar el presupuesto?", message: `Se borra el ${quoteNumberLabel(quote.number)} de ${quote.customerName}. No se puede deshacer.`, confirmLabel: "Borrar", danger: true }))) return;
            await run("delete", async () => {
              await deleteQuote(quote.id);
              await onDeleted();
            });
          })()}>Borrar</Button>
          <div className="pa-row">
            <Button variant="secondary" icon={Pencil} disabled={!!busy} onClick={onEdit}>Editar</Button>
            <Button variant="secondary" icon={Download} loading={busy === "pdf"} disabled={!!busy} onClick={() => void run("pdf", async () => downloadBlob(await buildQuotePdf(quote, sellerName), quoteFileName(quote)))}>Bajar PDF</Button>
            <Button icon={MessageCircle} loading={busy === "send"} disabled={!!busy || !waNumber(quote.customerPhone)} title={waNumber(quote.customerPhone) ? undefined : "Falta el celular del cliente"} onClick={() => void run("send", async () => {
              await sendQuote(quote, sellerName);
              if (quote.status === "borrador") {
                await setQuoteStatus(quote.id, "enviado", quote.statusNote);
                await onChanged("Se bajó el PDF y quedó como enviado.");
              }
            })}>Mandar por WhatsApp</Button>
          </div>
        </div>
      }
    >
      <div className="sq-form">
        <Card>
          <dl className="pa-dl">
            <dt>Cliente</dt><dd><strong>{quote.customerName}</strong>{quote.customerBusiness && ` · ${quote.customerBusiness}`}</dd>
            {quote.customerLocality && <><dt>Localidad</dt><dd>{quote.customerLocality}</dd></>}
            {quote.customerPhone && <><dt>Celular</dt><dd>{quote.customerPhone}</dd></>}
            <dt>Fecha</dt><dd>{formatDate(quote.createdAt)} · válido hasta el {validUntil(quote.createdAt, quote.validDays)}</dd>
            {quote.status === "vendido" && <><dt>Vendido el</dt><dd><strong>{formatIsoDate(quote.soldAt)}</strong></dd></>}
          </dl>
        </Card>
        <table className="sq-table">
          <thead><tr><th>Balanza</th><th>Cant.</th><th>Precio</th><th>Subtotal</th></tr></thead>
          <tbody>
            {quote.items.map((it, i) => (
              <tr key={i}>
                <td><strong>{it.model}</strong>{it.description && <div className="pa-muted">{it.description}</div>}</td>
                <td>{it.qty}</td>
                <td>{formatMoney(it.unitPrice)}</td>
                <td>{formatMoney(lineTotal(it))}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {quote.discount > 0 && <tr><td colSpan={3}>Descuento</td><td>- {formatMoney(quote.discount)}</td></tr>}
            <tr><td colSpan={3}><strong>Total</strong></td><td><strong>{formatMoney(quote.total)}</strong></td></tr>
          </tfoot>
        </table>
        {quote.notes && <p><span className="pa-muted">Observaciones: </span>{quote.notes}</p>}

        {cost && (
          <section className="pa-section">
            <h3 className="pa-section-title">Costo y ganancia <span className="pa-muted">(solo lo ves vos)</span></h3>
            <div className="sq-cost-line">
              <span>Costo {cost.saved === null ? "según la lista" : "de la venta"}: <strong>{formatMoney(cost.saved ?? cost.estimated)}</strong></span>
              <span>Ganancia: <span className={profit >= 0 ? "sq-profit-ok" : "sq-profit-bad"}>{formatMoney(profit)}</span>{quote.total > 0 && ` (${Math.round((profit / quote.total) * 100)}%)`}</span>
            </div>
            {quote.status === "vendido" && (
              <div className="sq-grid">
                <Field label="Costo real de esta venta" hint="Se guarda solo al marcarla vendida, con los costos de la lista. Corregilo si pagaste otro precio.">
                  {(id, n) => <Input id={id} aria-describedby={n} inputMode="decimal" value={costText} onChange={(e) => setCostText(e.target.value)} placeholder="0" />}
                </Field>
                <div>
                  <Button size="sm" variant="secondary" icon={Save} disabled={!!busy || costValue === (cost.saved ?? -1)} loading={busy === "cost"} onClick={() => void run("cost", async () => {
                    await setQuoteCost(quote.id, costValue);
                    await onChanged("Costo de la venta guardado.");
                  })}>Guardar costo</Button>
                </div>
              </div>
            )}
          </section>
        )}

        <section className="pa-section">
          <h3 className="pa-section-title">Seguimiento</h3>
          <div className="sq-grid">
            <Field label="Estado">
              {(id) => (
                <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as QuoteStatus)}>
                  {QUOTE_STATUSES.map((s) => <option key={s} value={s}>{QUOTE_STATUS_LABEL[s]}</option>)}
                </Select>
              )}
            </Field>
            {status === "vendido" && (
              <Field label="Fecha de venta">{(id) => <Input id={id} type="date" value={soldAt} max={todayIso()} onChange={(e) => setSoldAt(e.target.value)} />}</Field>
            )}
            <Field label="Nota" hint="Ej.: «lo piensa hasta el viernes», «compró en otro lado».">
              {(id, n) => <Input id={id} aria-describedby={n} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          </div>
          <div>
            <Button size="sm" disabled={!changed || !!busy} loading={busy === "status"} onClick={() => void run("status", async () => {
              await setQuoteStatus(quote.id, status, note, status === "vendido" ? soldAt : null);
              await onChanged(status === "vendido" ? `Vendido el ${formatIsoDate(soldAt)}.` : "Seguimiento guardado.");
            })}>Guardar seguimiento</Button>
          </div>
        </section>
      </div>
      {confirmDialog}
    </Modal>
  );
}

function PriceListEditor({ prices, costs, onChanged, onError }: {
  prices: PriceListItem[];
  /** Solo el admin: costo de cada balanza (null = no se muestra). */
  costs: Record<string, number> | null;
  onChanged: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const toRows = () => prices.map((p) => ({ ...p, priceText: moneyText(p.price), costText: costs ? moneyText(costs[p.id] ?? 0) : "" }));
  const [rows, setRows] = useState(toRows);
  const [savingId, setSavingId] = useState("");
  const [ask, confirmDialog] = useConfirm();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setRows(toRows()), [prices, costs]);

  const setRow = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((r) => r.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const dirty = (i: number) => {
    const r = rows[i];
    const p = prices.find((x) => x.id === r.id);
    const costChanged = costs !== null && num(r.costText) !== (costs[r.id] ?? 0);
    return !p || p.model !== r.model || p.description !== r.description || p.price !== num(r.priceText) || p.active !== r.active || costChanged;
  };
  const save = async (i: number) => {
    const r = rows[i];
    if (!r.model.trim()) return onError("El modelo no puede quedar vacío.");
    setSavingId(r.id || `new-${i}`);
    try {
      const id = await savePriceItem({ id: r.id || undefined, model: r.model, description: r.description, price: num(r.priceText), active: r.active, sortOrder: r.sortOrder || i + 1 });
      if (costs !== null && id && num(r.costText) !== (costs[id] ?? 0)) await setItemCost(id, num(r.costText));
      await onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "No se pudo guardar el precio.");
    } finally {
      setSavingId("");
    }
  };

  return (
    <Card title="Lista de precios" subtitle="Se carga una vez. En cada presupuesto se puede cambiar el precio sin tocar la lista. Precios en pesos, por balanza.">
      <div className="sq-prices">
        {rows.map((r, i) => (
          <div key={r.id || `new-${i}`} className="sq-price-row">
            <Field label="Modelo">{(id) => <Input id={id} value={r.model} onChange={(e) => setRow(i, { model: e.target.value })} />}</Field>
            <Field label="Detalle (sale en el PDF)">{(id) => <Input id={id} value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} />}</Field>
            <Field label="Precio" error={r.active && num(r.priceText) <= 0 ? "Sin precio" : undefined}>
              {(id, n) => <Input id={id} aria-describedby={n} inputMode="decimal" value={r.priceText} onChange={(e) => setRow(i, { priceText: e.target.value })} placeholder="0" />}
            </Field>
            {costs !== null && (() => {
              const price = num(r.priceText);
              const cost = num(r.costText);
              const gain = price - cost;
              return (
                <Field label="Costo (solo lo ves vos)" hint={price > 0 && cost > 0 ? `Ganás ${formatMoney(gain)} (${Math.round((gain / price) * 100)}%)` : undefined}>
                  {(id, n) => <Input id={id} aria-describedby={n} inputMode="decimal" value={r.costText} onChange={(e) => setRow(i, { costText: e.target.value })} placeholder="0" />}
                </Field>
              );
            })()}
            <Checkbox label="Se ofrece" checked={r.active} onChange={(e) => setRow(i, { active: e.target.checked })} />
            <div className="pa-row">
              <Button size="sm" icon={Save} disabled={!dirty(i) || !!savingId} loading={savingId === (r.id || `new-${i}`)} onClick={() => void save(i)}>Guardar</Button>
              <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Borrar ${r.model}`} disabled={!!savingId} onClick={() => void (async () => {
                if (!r.id) return setRows((x) => x.filter((_, k) => k !== i));
                if (!(await ask({ title: `¿Borrar ${r.model}?`, message: "Sale de la lista. Los presupuestos ya hechos no cambian.", confirmLabel: "Borrar", danger: true }))) return;
                try {
                  await deletePriceItem(r.id);
                  await onChanged();
                } catch (e) {
                  onError(e instanceof Error ? e.message : "No se pudo borrar.");
                }
              })()} />
            </div>
          </div>
        ))}
        <div>
          <Button variant="secondary" icon={Plus} onClick={() => setRows((x) => [...x, { id: "", model: "", description: "", price: 0, active: true, sortOrder: x.length + 1, priceText: "", costText: "" }])}>Agregar balanza</Button>
        </div>
      </div>
      {confirmDialog}
    </Card>
  );
}

/** Ventas y ganancia (solo el admin): lo vendido por mes, con costo, ganancia y margen. */
function SalesView({ quotes, costs, onOpen }: { quotes: Quote[]; costs: Record<string, number>; onOpen: (q: Quote) => void }) {
  const months = useMemo(() => salesMonths(quotes), [quotes]);
  const [month, setMonth] = useState(() => todayIso().slice(0, 7));
  const r = useMemo(() => salesReport(quotes, costs, month), [quotes, costs, month]);
  const monthOptions = months.includes(todayIso().slice(0, 7)) ? months : [todayIso().slice(0, 7), ...months];
  type Row = (typeof r.sales)[number];
  const columns: Column<Row>[] = [
    { key: "date", header: "Vendido el", render: (x) => formatIsoDate(x.quote.soldAt), sortValue: (x) => x.quote.soldAt ?? "", firstDir: "desc", csvValue: (x) => formatIsoDate(x.quote.soldAt) },
    { key: "number", header: "N.º", hideOn: "sm", render: (x) => quoteNumberLabel(x.quote.number), sortValue: (x) => x.quote.number },
    {
      key: "customer", header: "Cliente", main: true,
      render: (x) => (
        <div>
          <strong>{x.quote.customerName}</strong>
          <div className="pa-muted">{x.quote.items.map((it) => `${it.qty} × ${it.model}`).join(", ")}</div>
        </div>
      ),
      sortValue: (x) => x.quote.customerName.toLowerCase(), csvValue: (x) => x.quote.customerName
    },
    { key: "total", header: "Vendido", align: "right", render: (x) => formatMoney(x.quote.total), sortValue: (x) => x.quote.total, csvValue: (x) => x.quote.total },
    { key: "cost", header: "Costo", align: "right", render: (x) => (x.cost === null ? <Badge tone="warn">Falta costo</Badge> : formatMoney(x.cost)), sortValue: (x) => x.cost ?? -1, csvValue: (x) => x.cost ?? "" },
    {
      key: "profit", header: "Ganancia", align: "right",
      render: (x) => (x.profit === null ? "—" : <span className={x.profit >= 0 ? "sq-profit-ok" : "sq-profit-bad"}>{formatMoney(x.profit)}</span>),
      sortValue: (x) => x.profit ?? -Infinity, csvValue: (x) => x.profit ?? ""
    }
  ];
  return (
    <>
      <div className="pa-row">
        <Select aria-label="Mes" value={month} onChange={(e) => setMonth(e.target.value)}>
          {monthOptions.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          <option value="">Todos los meses</option>
        </Select>
      </div>
      <div className="pa-kpis">
        <Kpi label="Vendido" value={formatMoney(r.sold)} hint={`${r.sales.length} ${r.sales.length === 1 ? "venta" : "ventas"}`} />
        <Kpi label="Costo" value={formatMoney(r.cost)} hint="Lo que pagamos las balanzas" />
        <Kpi label="Ganancia" value={formatMoney(r.profit)} hint="Vendido menos costo" />
        <Kpi label="Margen" value={r.margin === null ? "—" : `${Math.round(r.margin * 100)}%`} hint="Ganancia sobre lo vendido" />
      </div>
      {r.missingCost > 0 && (
        <Alert tone="warn" title="Ventas sin costo">
          {r.missingCost === 1 ? "Una venta no tiene" : `${r.missingCost} ventas no tienen`} costo y no suman a la ganancia. Abrila y cargá el costo real.
        </Alert>
      )}
      <DataTable
        rows={r.sales}
        columns={columns}
        rowKey={(x) => x.quote.id}
        searchText={(x) => [x.quote.customerName, x.quote.customerBusiness, String(x.quote.number), ...x.quote.items.map((it) => it.model)].join(" ")}
        searchPlaceholder="Buscar por cliente o balanza…"
        defaultSort={{ key: "date", dir: "desc" }}
        exportName={`ventas-balanzas-${month || "todas"}`}
        onRowClick={(x) => onOpen(x.quote)}
        emptyTitle="No hay ventas en este mes"
        emptyText="Cuando un presupuesto pasa a «Vendido» aparece acá, con su fecha de venta."
      />
    </>
  );
}
