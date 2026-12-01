import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { normalizeCode, type CampaignForm, type CouponDef, type CouponKind } from "./coupon-logic";

// Cupones (migración 265, Supermercado).

export interface CouponCampaign extends CouponDef {
  id: string;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
  singleUse: boolean;
  maxUses: number | null;
  active: boolean;
  createdAt: string;
  codes: number;
  used: number;
  discountTotal: number;
  salesTotal: number;
  firstCode: string | null;
}

export interface ReservedCoupon extends CouponDef {
  useId: string;
  code: string;
  name: string;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function listCouponCampaigns(): Promise<CouponCampaign[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("coupon_campaigns_report");
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") return []; // base sin la 265
    throw toError(error);
  }
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    kind: r.kind as CouponKind,
    value: Number(r.value),
    maxDiscount: num(r.max_discount),
    minPurchase: Number(r.min_purchase ?? 0),
    startsOn: (r.starts_on as string | null) ?? null,
    endsOn: (r.ends_on as string | null) ?? null,
    singleUse: r.single_use === true,
    maxUses: num(r.max_uses),
    active: r.active === true,
    createdAt: String(r.created_at),
    codes: Number(r.codes ?? 0),
    used: Number(r.used ?? 0),
    discountTotal: Number(r.discount_total ?? 0),
    salesTotal: Number(r.sales_total ?? 0),
    firstCode: (r.first_code as string | null) ?? null
  }));
}

/** Los códigos de una campaña, con si ya se usaron (de a páginas: puede haber miles). */
export async function listCampaignCodes(campaignId: string): Promise<Array<{ code: string; used: boolean }>> {
  if (!supabase) return [];
  const codes: Array<{ id: string; code: string }> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("coupons").select("id,code").eq("campaign_id", campaignId).order("code").range(from, from + 999);
    if (error) throw toError(error);
    codes.push(...((data ?? []) as Array<{ id: string; code: string }>));
    if (!data || data.length < 1000) break;
  }
  const used = new Set<string>();
  for (let i = 0; i < codes.length; i += 200) {
    const { data, error } = await supabase.from("coupon_uses").select("coupon_id").eq("status", "usado").in("coupon_id", codes.slice(i, i + 200).map((c) => c.id));
    if (error) throw toError(error);
    for (const u of (data ?? []) as Array<{ coupon_id: string }>) used.add(u.coupon_id);
  }
  return codes.map((c) => ({ code: c.code, used: used.has(c.id) }));
}

export async function createCouponCampaign(f: CampaignForm): Promise<string> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("create_coupon_campaign", {
    p_name: f.name.trim(),
    p_kind: f.kind,
    p_value: f.value,
    p_max_discount: f.kind === "pct" ? f.maxDiscount : null,
    p_min_purchase: f.minPurchase,
    p_starts_on: f.startsOn || null,
    p_ends_on: f.endsOn || null,
    p_single_use: f.singleUse,
    p_code: f.singleUse ? null : normalizeCode(f.code),
    p_count: f.singleUse ? f.count : null,
    p_max_uses: f.singleUse ? null : f.maxUses
  });
  if (error) throw toError(error);
  return String(data);
}

export async function setCouponCampaignActive(id: string, active: boolean): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("set_coupon_campaign_active", { p_campaign_id: id, p_active: active });
  if (error) throw toError(error);
}

/** La caja reserva el cupón para el ticket: el cupón o el motivo por el que no vale. */
export async function reserveCoupon(code: string, total: number, branchId: string): Promise<{ coupon: ReservedCoupon } | { error: string }> {
  if (!supabase) return { error: "Los cupones necesitan conexión con el servidor." };
  const { data, error } = await supabase.rpc("reserve_coupon", { p_code: normalizeCode(code), p_total: total, p_branch_id: branchId });
  if (error) throw toError(error);
  const r = (data ?? {}) as Record<string, unknown>;
  if (r.ok !== true) return { error: String(r.error ?? "Ese cupón no vale.") };
  return {
    coupon: {
      useId: String(r.use_id),
      code: String(r.code),
      name: String(r.name),
      kind: r.kind as CouponKind,
      value: Number(r.value),
      maxDiscount: num(r.max_discount),
      minPurchase: Number(r.min_purchase ?? 0)
    }
  };
}

export async function confirmCouponUse(useId: string, saleId: string, discount: number): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.rpc("confirm_coupon_use", { p_use_id: useId, p_sale_id: saleId, p_discount: discount });
  if (error) throw toError(error);
}

export async function releaseCouponUse(useId: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.rpc("release_coupon_use", { p_use_id: useId });
  if (error) throw toError(error);
}
