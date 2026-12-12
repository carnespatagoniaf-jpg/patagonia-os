import { useCallback, useEffect, useState } from "react";
import { parseAmount } from "../../lib/money";
import { isSupabaseConfigured } from "../../lib/supabase";
import { formatMoney } from "../shifts/format";
import { campaignFormError, couponLabel, normalizeCode, type CampaignForm } from "./coupon-logic";
import { createCouponCampaign, listCampaignCodes, listCouponCampaigns, setCouponCampaignActive, type CouponCampaign } from "./coupons-service";
import { argentinaToday } from "./promo-engine";

// Cupones (migración 265, Sistema Supermercado): campañas con un código general (VERANO10) o con códigos de un solo
// uso para repartir. La cajera los carga en la caja; acá se ve cuántos se usaron, cuánto se descontó y cuánto se vendió.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const fmtDay = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");

const emptyForm = (): CampaignForm => ({ name: "", kind: "pct", value: 0, maxDiscount: null, minPurchase: 0, startsOn: "", endsOn: "", singleUse: false, code: "", count: 50, maxUses: null });

export function Coupons() {
  const today = argentinaToday().date;
  const [list, setList] = useState<CouponCampaign[]>([]);
  const [message, setMessage] = useState("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<CampaignForm>(emptyForm);
  const [text, setText] = useState({ value: "", max: "", min: "", count: "50", maxUses: "" });
  const [busy, setBusy] = useState(false);
  const [codesOf, setCodesOf] = useState<{ id: string; codes: Array<{ code: string; used: boolean }> } | null>(null);

  const reload = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    try {
      setList(await listCouponCampaigns());
    } catch (err) {
      setMessage(errorText(err, "No se pudieron cargar los cupones."));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const current: CampaignForm = {
    ...form,
    value: parseAmount(text.value) || 0,
    maxDiscount: text.max.trim() ? parseAmount(text.max) || 0 : null,
    minPurchase: parseAmount(text.min) || 0,
    count: Math.round(parseAmount(text.count) || 0),
    maxUses: text.maxUses.trim() ? Math.round(parseAmount(text.maxUses) || 0) : null
  };

  async function save() {
    const problem = campaignFormError(current, today);
    if (problem) return setMessage(problem);
    setBusy(true);
    setMessage("");
    try {
      const id = await createCouponCampaign(current);
      setCreating(false);
      setForm(emptyForm());
      setText({ value: "", max: "", min: "", count: "50", maxUses: "" });
      await reload();
      setMessage(current.singleUse ? `Listo: ${current.count} códigos generados. Tocá "Ver códigos" para copiarlos.` : `Listo: el cupón ${normalizeCode(current.code)} ya se puede usar en la caja.`);
      if (current.singleUse) await showCodes(id);
    } catch (err) {
      setMessage(errorText(err, "No se pudo crear la campaña."));
    } finally {
      setBusy(false);
    }
  }

  async function showCodes(id: string) {
    if (codesOf?.id === id) return setCodesOf(null);
    try {
      setCodesOf({ id, codes: await listCampaignCodes(id) });
    } catch (err) {
      setMessage(errorText(err, "No se pudieron cargar los códigos."));
    }
  }

  async function copyCodes(c: CouponCampaign) {
    const codes = codesOf?.id === c.id ? codesOf.codes : await listCampaignCodes(c.id);
    const free = codes.filter((x) => !x.used).map((x) => x.code);
    try {
      await navigator.clipboard.writeText([`${c.name} · ${couponLabel(c)}${c.endsOn ? ` · vence el ${fmtDay(c.endsOn)}` : ""}`, ...free].join("\n"));
      setMessage(`Copiados ${free.length} códigos sin usar.`);
    } catch {
      setMessage("No se pudo copiar.");
    }
  }

  async function toggle(c: CouponCampaign) {
    if (c.active && !window.confirm(`¿Dar de baja "${c.name}"? Sus códigos dejan de valer en la caja.`)) return;
    try {
      await setCouponCampaignActive(c.id, !c.active);
      await reload();
    } catch (err) {
      setMessage(errorText(err, "No se pudo cambiar."));
    }
  }

  const set = (patch: Partial<CampaignForm>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">PRECIOS</p>
          <h1>Cupones</h1>
          <p className="muted">Un código para todos (ej. VERANO10) o códigos de un solo uso para repartir. La cajera lo escribe al cobrar y el descuento sale solo.</p>
        </div>
        {!creating && <button onClick={() => { setCreating(true); setMessage(""); }}>+ Nueva campaña</button>}
      </header>
      {message && <div className="message">{message}</div>}
      {!isSupabaseConfigured && <div className="message warning">Modo demo: los cupones necesitan el servidor.</div>}

      {creating && (
        <section className="panel">
          <div className="panel-title"><h2>Nueva campaña</h2></div>
          <div className="form-grid no-stack" style={{ alignItems: "end" }}>
            <label>Nombre<input value={form.name} maxLength={80} placeholder="Ej. Verano 10 %" onChange={(e) => set({ name: e.target.value })} /></label>
            <label>
              Descuento
              <select value={form.kind} onChange={(e) => set({ kind: e.target.value as CampaignForm["kind"] })}>
                <option value="pct">% del ticket</option>
                <option value="monto">$ fijos</option>
              </select>
            </label>
            <label>{form.kind === "pct" ? "Porcentaje" : "Pesos"}<input inputMode="decimal" value={text.value} placeholder={form.kind === "pct" ? "10" : "500"} onChange={(e) => setText({ ...text, value: e.target.value })} /></label>
            {form.kind === "pct" && <label>Tope $ (opcional)<input inputMode="decimal" value={text.max} placeholder="Sin tope" onChange={(e) => setText({ ...text, max: e.target.value })} /></label>}
            <label>Compra mínima $<input inputMode="decimal" value={text.min} placeholder="0" onChange={(e) => setText({ ...text, min: e.target.value })} /></label>
            <label>Desde (opcional)<input type="date" value={form.startsOn} onChange={(e) => set({ startsOn: e.target.value })} /></label>
            <label>Hasta (opcional)<input type="date" min={today} value={form.endsOn} onChange={(e) => set({ endsOn: e.target.value })} /></label>
          </div>
          <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 10 }}>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" style={{ width: "auto" }} checked={!form.singleUse} onChange={() => set({ singleUse: false })} /> Un código para todos</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" style={{ width: "auto" }} checked={form.singleUse} onChange={() => set({ singleUse: true })} /> Códigos de un solo uso</label>
            {form.singleUse ? (
              <label>Cuántos códigos<input inputMode="numeric" value={text.count} onChange={(e) => setText({ ...text, count: e.target.value })} /></label>
            ) : (
              <>
                <label>Código<input value={form.code} maxLength={24} placeholder="VERANO10" onChange={(e) => set({ code: normalizeCode(e.target.value) })} /></label>
                <label>Tope de usos (opcional)<input inputMode="numeric" value={text.maxUses} placeholder="Sin tope" onChange={(e) => setText({ ...text, maxUses: e.target.value })} /></label>
              </>
            )}
          </div>
          {current.value > 0 && <p className="muted" style={{ margin: "10px 0 0" }}>Queda: {couponLabel(current)}.</p>}
          <div className="form-actions" style={{ marginTop: 12 }}>
            <button disabled={busy || !isSupabaseConfigured} onClick={() => void save()}>{busy ? "Creando…" : "Crear"}</button>
            <button className="secondary" onClick={() => setCreating(false)}>Cancelar</button>
          </div>
        </section>
      )}

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title"><h2>Campañas</h2></div>
        {list.length === 0 ? (
          <p className="muted">Todavía no hay cupones.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Campaña</th><th>Código</th><th>Vale</th><th className="num">Usos</th><th className="num">Descontado</th><th className="num">Vendido</th><th></th></tr></thead>
              <tbody>
                {list.map((c) => (
                  <tr key={c.id} style={c.active ? undefined : { opacity: 0.55 }}>
                    <td>
                      {c.name}
                      <small className="muted" style={{ display: "block" }}>{couponLabel(c)}</small>
                    </td>
                    <td>{c.singleUse ? `${c.codes} de un uso` : <code>{c.firstCode}</code>}</td>
                    <td className="muted" style={{ fontSize: 13 }}>
                      {!c.active ? "Dada de baja" : c.endsOn && c.endsOn < today ? "Vencida" : c.startsOn || c.endsOn ? `${c.startsOn ? `desde ${fmtDay(c.startsOn)} ` : ""}${c.endsOn ? `hasta ${fmtDay(c.endsOn)}` : ""}` : "Siempre"}
                    </td>
                    <td className="num">{c.used}{c.singleUse ? ` / ${c.codes}` : c.maxUses ? ` / ${c.maxUses}` : ""}</td>
                    <td className="num">{formatMoney(c.discountTotal)}</td>
                    <td className="num">{formatMoney(c.salesTotal)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {c.singleUse && (
                        <>
                          <button type="button" className="link-button" onClick={() => void showCodes(c.id)}>{codesOf?.id === c.id ? "Ocultar" : "Ver códigos"}</button>{" "}
                          <button type="button" className="link-button" onClick={() => void copyCodes(c)}>Copiar</button>{" "}
                        </>
                      )}
                      <button type="button" className="link-button" onClick={() => void toggle(c)}>{c.active ? "Dar de baja" : "Reactivar"}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {codesOf && (
          <div style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: 6 }}>
            {codesOf.codes.map((x) => (
              <code key={x.code} style={{ padding: "2px 6px", border: "1px solid #d6dce5", borderRadius: 6, textDecoration: x.used ? "line-through" : undefined, opacity: x.used ? 0.5 : 1 }}>{x.code}</code>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
