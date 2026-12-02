// Cobro online de la tienda (migración 269): Checkout Pro de Mercado Pago en la cuenta DEL NEGOCIO.
//
// La clave de acceso es la misma que usa el posnet integrado (payment_terminal_credentials, cifrada; ver mp-point). La
// plata entra a la cuenta del súper, no a la nuestra.
//
// Sin sesión (la tienda es pública): deploy con --no-verify-jwt. Nada de lo que llega se cree: el pedido se busca por
// tienda + código, el importe sale de la base y el estado del pago se pregunta SIEMPRE a Mercado Pago con la clave del
// negocio.
//
//   POST { action: "create", slug, code }   crea el cobro del pedido y devuelve { url } (a donde mandar al cliente).
//   POST { action: "check", slug, code }    pregunta a Mercado Pago cómo quedó y devuelve { payStatus, amount }.
//   ?o=<pedido>  (aviso de Mercado Pago, notification_url): hace lo mismo que "check" para ese pedido.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const VAULT_KEY = Deno.env.get("POS_VAULT_KEY") || Deno.env.get("ARCA_VAULT_KEY") || "";
const MP_API = "https://api.mercadopago.com";
const DEFAULT_SITE = "https://app.patagoniasystem.com.ar";
/** Desde dónde se puede volver después de pagar (la app publicada, sus vistas previas y la compu de desarrollo). */
const SITE_OK = /^(https:\/\/([a-z0-9-]+\.)?patagoniasystem\.com\.ar|https:\/\/([a-z0-9-]+--)?sistemapatagonia\.netlify\.app|http:\/\/localhost:\d{2,5})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
};
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

class UserError extends Error {}
// deno-lint-ignore no-explicit-any
type Row = any;

// ---------- la clave del negocio (mismo cifrado que mp-point) ----------

async function vaultKey(): Promise<CryptoKey> {
  if (!VAULT_KEY) throw new Error("Falta el secreto POS_VAULT_KEY (o ARCA_VAULT_KEY) en la Edge Function.");
  const raw = Uint8Array.from(atob(VAULT_KEY), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
}
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function tokenFor(admin: SupabaseClient, companyId: string): Promise<string> {
  const { data } = await admin.from("payment_terminal_credentials").select("token_cipher,token_iv").eq("company_id", companyId).eq("provider", "mp_point").maybeSingle();
  if (!data) throw new UserError("El pago online no está disponible ahora. Avisale al negocio.");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(data.token_iv) }, await vaultKey(), fromB64(data.token_cipher));
  return new TextDecoder().decode(plain);
}

async function mp(token: string, method: string, path: string, body?: unknown): Promise<Row> {
  const res = await fetch(`${MP_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data: Row = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text.slice(0, 300) };
  }
  if (!res.ok) {
    console.error("tienda-pago: Mercado Pago", res.status, path, text.slice(0, 500));
    throw new UserError("Mercado Pago no respondió bien. Probá de nuevo en un rato.");
  }
  return data;
}

// ---------- el pedido ----------

async function orderFor(admin: SupabaseClient, slug: unknown, code: unknown): Promise<Row> {
  const s = String(slug ?? "").trim().toLowerCase();
  const c = String(code ?? "").trim().toUpperCase();
  if (!/^[a-z0-9-]{2,60}$/.test(s) || !/^[0-9A-F]{6}$/.test(c)) throw new UserError("No encontramos el pedido.");
  const { data, error } = await admin.rpc("store_order_for_payment", { p_slug: s, p_code: c });
  if (error) throw error;
  if (!data?.ok) throw new UserError(String(data?.error ?? "No encontramos el pedido."));
  if (data.payment_method !== "online" || !data.pay_status) throw new UserError("Este pedido se paga al recibir.");
  return { ...data, slug: s };
}

function siteFrom(req: Request): string {
  const origin = (req.headers.get("origin") ?? "").replace(/\/$/, "");
  return SITE_OK.test(origin) ? origin : DEFAULT_SITE;
}

async function create(admin: SupabaseClient, req: Request, body: Row) {
  const order = await orderFor(admin, body.slug, body.code);
  if (order.pay_status === "aprobado") return { alreadyPaid: true };
  if (order.pay_status === "devuelto") throw new UserError("Este pago ya se devolvió. Escribile al negocio.");
  if (order.status === "cancelado" || order.status === "entregado") throw new UserError("Este pedido ya no se puede pagar.");
  if (!order.store_active) throw new UserError("La tienda no está tomando pagos ahora.");
  if (Date.now() - new Date(order.created_at).getTime() > 3 * 86400_000) throw new UserError("Este pedido es viejo: hacé uno nuevo o escribile al negocio.");
  const amount = Number(order.pay_amount);
  if (!(amount > 0)) throw new UserError("El pedido no tiene importe.");

  const token = await tokenFor(admin, order.company_id);
  const site = siteFrom(req);
  const back = `${site}/tienda/${order.slug}?pedido=${order.code}`;
  const pref = await mp(token, "POST", "/checkout/preferences", {
    items: [{ id: order.code, title: `Pedido ${order.code} · ${String(order.store_name).slice(0, 120)}`, quantity: 1, unit_price: amount, currency_id: "ARS" }],
    payer: { name: String(order.customer_name ?? "").slice(0, 80) },
    external_reference: order.order_id,
    back_urls: { success: back, failure: back, pending: back },
    // Mercado Pago solo vuelve solo a una dirección https.
    ...(back.startsWith("https://") ? { auto_return: "approved" } : {}),
    notification_url: `${SUPABASE_URL}/functions/v1/tienda-pago?o=${order.order_id}`,
    // Aprobado o rechazado en el momento: sin cupones de pago en efectivo que quedan "pendientes" días.
    binary_mode: true,
    payment_methods: { excluded_payment_types: [{ id: "ticket" }, { id: "atm" }] },
    expires: true,
    expiration_date_to: new Date(Date.now() + 24 * 3600_000).toISOString()
  });
  const url = String(pref?.init_point ?? "");
  if (!/^https:\/\//.test(url)) throw new UserError("Mercado Pago no devolvió el link de pago.");
  return { url };
}

/** Pregunta a Mercado Pago por los pagos del pedido y guarda cómo quedó. */
async function sync(admin: SupabaseClient, orderId: string, companyId: string) {
  const token = await tokenFor(admin, companyId);
  const found = await mp(token, "GET", `/v1/payments/search?external_reference=${orderId}&sort=date_created&criteria=asc&limit=30`);
  const payments: Row[] = found?.results ?? [];
  let status: string | null = null;
  for (const p of payments) {
    if (String(p.external_reference ?? "") !== orderId) continue;
    const { data, error } = await admin.rpc("store_set_online_payment", {
      p_order_id: orderId, p_payment_id: String(p.id), p_status: String(p.status ?? ""), p_amount: Number(p.transaction_amount ?? 0)
    });
    if (error) throw error;
    status = String(data);
  }
  return status;
}

async function check(admin: SupabaseClient, body: Row) {
  const order = await orderFor(admin, body.slug, body.code);
  const synced = await sync(admin, order.order_id, order.company_id);
  return { payStatus: synced ?? order.pay_status, amount: Number(order.pay_amount) };
}

async function notification(admin: SupabaseClient, orderId: string) {
  const { data } = await admin.from("customer_orders").select("company_id,payment_method").eq("id", orderId).maybeSingle();
  if (!data || data.payment_method !== "online") return;
  await sync(admin, orderId, data.company_id);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const orderParam = new URL(req.url).searchParams.get("o");
  if (orderParam !== null) {
    // Aviso de Mercado Pago. Con 200 deja de reintentar; con 500 (Mercado Pago o la base fallaron) vuelve a avisar.
    if (!UUID.test(orderParam)) return new Response("ok");
    try {
      await notification(admin, orderParam);
      return new Response("ok");
    } catch (err) {
      console.error("tienda-pago: aviso", orderParam, err);
      return new Response("error", { status: err instanceof UserError ? 200 : 500 });
    }
  }
  if (req.method !== "POST") return jsonResponse({ error: "Método no permitido" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    switch (body.action) {
      case "create":
        return jsonResponse(await create(admin, req, body));
      case "check":
        return jsonResponse(await check(admin, body));
      default:
        return jsonResponse({ error: "Acción desconocida" }, 400);
    }
  } catch (err) {
    if (!(err instanceof UserError)) console.error("tienda-pago", err);
    return jsonResponse({ error: err instanceof UserError ? err.message : "No se pudo conectar con el pago. Probá de nuevo." });
  }
});
