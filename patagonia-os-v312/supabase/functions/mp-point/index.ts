// Posnet integrado: Mercado Pago Point con la API de Orders (Supermercado, fase 2, migración 261).
//
// La caja manda el importe al posnet de SU caja (payment_terminals: sucursal + número de caja), el cliente pasa la
// tarjeta en el posnet y la caja consulta cada 2 s hasta que el cobro queda aprobado, rechazado o cancelado. Recién con
// el cobro aprobado se guarda la venta (pos_sales) con el pago en la cuenta de cobro de esa terminal; la venta queda
// unida a su cobro (link_terminal_order_sale) para controlar contra la liquidación de Mercado Pago.
//
// La clave de acceso (Access Token) de Mercado Pago es DEL NEGOCIO (la plata entra a su cuenta, no a la nuestra). Se
// guarda cifrada (AES-GCM) en payment_terminal_credentials, que no tiene políticas: solo esta función la lee. Secreto
// del cifrado: POS_VAULT_KEY (32 bytes en base64). Desde la auditoría del 02/12 ya no cae en ARCA_VAULT_KEY.
//
// Acciones (POST JSON, con la sesión del usuario):
//   { action: "status" }                            dueño/admin: si hay clave cargada (últimos 4) y las terminales asignadas.
//   { action: "save_token", token }                 dueño/admin: prueba la clave contra Mercado Pago y la guarda cifrada.
//   { action: "delete_token" }                      dueño/admin: borra la clave.
//   { action: "list_terminals" }                    dueño/admin: los posnet de la cuenta de Mercado Pago.
//   { action: "setup_terminal", terminalId }        dueño/admin: pasa el posnet a modo integrado (PDV).
//   { action: "charge", terminalId, amount, reference, description? }
//                                                   cualquiera de la caja: manda el cobro al posnet. terminalId es el
//                                                   id de payment_terminals; reference es un uuid de la caja (sirve de
//                                                   clave de idempotencia: reintentar con la misma no cobra dos veces).
//   { action: "order_status", reference }           el estado del cobro (y lo guarda).
//   { action: "cancel", reference }                 cancela un cobro que todavía está en el posnet (o el QR).
//
// QR de Mercado Pago (286, a pedido: companies.features 'qr_mercado_pago', cualquier plan): la caja muestra un QR con el importe de la venta
// (Orders tipo "qr", modo dinámico) y el cliente lo escanea. Usa la misma clave de acceso de la cuenta del negocio.
//   { action: "qr_stores" }                         dueño/admin: los locales (stores) de la cuenta de Mercado Pago.
//   { action: "qr_setup", branchId, registerNo, accountId, storeId?, address? }
//                                                   dueño/admin: crea la caja de Mercado Pago (POS) de esa caja del
//                                                   sistema, en un local existente o en uno nuevo con esa dirección.
//   { action: "qr_remove", terminalId }             dueño/admin: saca el QR de esa caja.
//   { action: "qr_charge", terminalId, amount, reference, description? }
//                                                   cualquiera de la caja: pide el QR con el importe (devuelve qrData).
//   order_status y cancel sirven igual para el QR.
//
// API de Mercado Pago (Orders, type "point"):
//   POST /v1/orders                      { type: "point", external_reference, transactions.payments[].amount "24.00",
//                                          config.point.terminal_id }  + X-Idempotency-Key
//   GET  /v1/orders/{id}
//   POST /v1/orders/{id}/cancel          + X-Idempotency-Key (solo mientras está "at_terminal")
//   GET  /terminals/v1/list
//   PATCH /terminals/v1/setup            { terminals: [{ id, operating_mode: "PDV" }] }

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// Clave propia del posnet y la tienda (auditoría 02/12, A-03): ya no se usa la de ARCA.
const VAULT_KEY = Deno.env.get("POS_VAULT_KEY") ?? "";
const MP_API = "https://api.mercadopago.com";
/** Lo más que se manda a un posnet de una vez (evita un importe absurdo por un error de tipeo). */
const MAX_AMOUNT = 50_000_000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

class UserError extends Error {}

// deno-lint-ignore no-explicit-any
type Row = any;

// ---------- cifrado de la clave de Mercado Pago ----------

async function vaultKey(): Promise<CryptoKey> {
  if (!VAULT_KEY) throw new Error("Falta el secreto POS_VAULT_KEY en la Edge Function.");
  const raw = Uint8Array.from(atob(VAULT_KEY), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function encrypt(text: string): Promise<{ cipher: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await vaultKey(), new TextEncoder().encode(text)));
  return { cipher: toB64(cipher), iv: toB64(iv) };
}
async function decrypt(cipher: string, iv: string): Promise<string> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await vaultKey(), fromB64(cipher));
  return new TextDecoder().decode(plain);
}

async function tokenFor(admin: SupabaseClient, companyId: string): Promise<string> {
  const { data } = await admin.from("payment_terminal_credentials").select("token_cipher,token_iv").eq("company_id", companyId).eq("provider", "mp_point").maybeSingle();
  if (!data) throw new UserError("Falta conectar la cuenta de Mercado Pago (Caja → Control de caja → Mercado Pago).");
  return decrypt(data.token_cipher, data.token_iv);
}

// ---------- Mercado Pago ----------

async function mp(token: string, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Row> {
  const res = await fetch(`${MP_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...extraHeaders },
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
    const detail = data?.errors?.[0]?.message ?? data?.message ?? data?.error ?? `HTTP ${res.status}`;
    if (res.status === 401) throw new UserError("Mercado Pago rechazó la clave de acceso: cargala de nuevo.");
    throw new UserError(`Mercado Pago: ${detail}`);
  }
  return data;
}

/** "1234.5" → "1234.50" (la API de Orders pide el importe como texto con 2 decimales). */
export function amountText(amount: number): string {
  return (Math.round(amount * 100) / 100).toFixed(2);
}

/** Lo que la caja necesita saber del cobro, sacado de la orden de Mercado Pago. */
function summarize(order: Row) {
  const pay = order?.transactions?.payments?.[0] ?? {};
  const method = pay.payment_method ?? {};
  return {
    orderId: String(order?.id ?? ""),
    status: String(order?.status ?? "created"),
    statusDetail: order?.status_detail ? String(order.status_detail) : null,
    paymentId: pay.id ? String(pay.id) : null,
    paymentStatus: pay.status ? String(pay.status) : null,
    cardBrand: method.id ? String(method.id) : null,
    cardType: method.type ? String(method.type) : null,
    installments: method.installments ? Number(method.installments) : null,
    qrData: order?.type_response?.qr_data ? String(order.type_response.qr_data) : null,
    cardLast4: pay.card?.last_four_digits ? String(pay.card.last_four_digits) : (method.last_four_digits ? String(method.last_four_digits) : null),
    authorizationCode: pay.authorization_code ? String(pay.authorization_code) : (pay.reference?.authorization_code ? String(pay.reference.authorization_code) : null)
  };
}

// ---------- quién llama ----------

async function caller(req: Request, admin: SupabaseClient) {
  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data: userData } = await userClient.auth.getUser();
  const user = userData?.user;
  if (!user) throw new UserError("Sesión vencida: volvé a entrar.");
  const { data: profile } = await admin.from("profiles").select("company_id,branch_id,role,active").eq("id", user.id).maybeSingle();
  if (!profile?.active || !profile.company_id) throw new UserError("Perfil inválido.");
  const { data: company } = await admin.from("companies").select("active,features").eq("id", profile.company_id).maybeSingle();
  if (!company?.active) throw new UserError("La empresa está desactivada.");
  const supermercado = (company.features ?? []).includes("sistema_supermercado");
  const qr = (company.features ?? []).includes("qr_mercado_pago");
  return { userId: user.id as string, companyId: profile.company_id as string, role: profile.role as string, supermercado, qr };
}

/** El QR en la caja se prende a pedido por empresa (companies.features 'qr_mercado_pago'). */
function requireQr(who: { qr: boolean }) {
  if (!who.qr) throw new UserError("El QR de Mercado Pago en la caja no está activado para esta empresa.");
}

/** El posnet Point es del Sistema Supermercado; el QR y la clave de la cuenta, de todas las empresas. */
function requireSupermercado(who: { supermercado: boolean }) {
  if (!who.supermercado) throw new UserError("El posnet integrado es del Sistema Supermercado.");
}

function requireAdmin(role: string) {
  if (role !== "owner" && role !== "admin") throw new UserError("Solo el dueño o un administrador configura el posnet.");
}

// ---------- acciones ----------

async function status(admin: SupabaseClient, companyId: string) {
  const { data: cred } = await admin.from("payment_terminal_credentials").select("token_last4,updated_at").eq("company_id", companyId).eq("provider", "mp_point").maybeSingle();
  const { data: terminals } = await admin.from("payment_terminals").select("id,branch_id,register_no,terminal_id,name,account_id,active").eq("company_id", companyId).order("register_no");
  return { hasToken: Boolean(cred), tokenLast4: cred?.token_last4 ?? null, updatedAt: cred?.updated_at ?? null, terminals: terminals ?? [] };
}

async function saveToken(admin: SupabaseClient, companyId: string, userId: string, raw: unknown) {
  const token = String(raw ?? "").trim();
  if (!/^(APP_USR|TEST)-[\w-]{20,}$/.test(token)) throw new UserError("Eso no parece una clave de acceso de Mercado Pago (empieza con APP_USR-).");
  // Se prueba antes de guardar: si Mercado Pago no la acepta, no se guarda. (/users/me anda con cualquier clave, tenga
  // posnet o no: la del QR no siempre tiene permiso de terminales.)
  await mp(token, "GET", "/users/me");
  const { cipher, iv } = await encrypt(token);
  const { error } = await admin.from("payment_terminal_credentials").upsert({
    company_id: companyId, provider: "mp_point", token_cipher: cipher, token_iv: iv, token_last4: token.slice(-4), updated_by: userId, updated_at: new Date().toISOString()
  });
  if (error) throw error;
  await admin.from("audit_log").insert({ company_id: companyId, user_id: userId, action: "pos.mp_point_token", entity_type: "company", entity_id: companyId, new_data: { last4: token.slice(-4) } });
  return { ok: true, tokenLast4: token.slice(-4) };
}

async function deleteToken(admin: SupabaseClient, companyId: string, userId: string) {
  await admin.from("payment_terminal_credentials").delete().eq("company_id", companyId).eq("provider", "mp_point");
  await admin.from("audit_log").insert({ company_id: companyId, user_id: userId, action: "pos.mp_point_token_deleted", entity_type: "company", entity_id: companyId });
  return { ok: true };
}

async function listTerminals(admin: SupabaseClient, companyId: string) {
  const token = await tokenFor(admin, companyId);
  const data = await mp(token, "GET", "/terminals/v1/list?limit=50");
  const list: Row[] = data?.data?.terminals ?? data?.terminals ?? [];
  return {
    terminals: list.map((t) => ({
      id: String(t.id),
      posId: t.pos_id ?? null,
      storeId: t.store_id ?? null,
      externalPosId: t.external_pos_id ?? null,
      operatingMode: t.operating_mode ?? null
    }))
  };
}

async function setupTerminal(admin: SupabaseClient, companyId: string, terminalId: unknown) {
  const id = String(terminalId ?? "").trim();
  if (id.length < 3) throw new UserError("Elegí el posnet.");
  const token = await tokenFor(admin, companyId);
  await mp(token, "PATCH", "/terminals/v1/setup", { terminals: [{ id, operating_mode: "PDV" }] });
  return { ok: true };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function charge(admin: SupabaseClient, who: { userId: string; companyId: string }, body: Row) {
  const reference = String(body.reference ?? "");
  if (!UUID.test(reference)) throw new UserError("Referencia del cobro inválida.");
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) throw new UserError("Importe inválido para el posnet.");

  // Reintento con la misma referencia: devuelve el cobro que ya estaba (nunca se cobra dos veces).
  const { data: existing } = await admin.from("pos_terminal_orders").select("*").eq("external_reference", reference).maybeSingle();
  if (existing) {
    if (existing.company_id !== who.companyId) throw new UserError("Referencia del cobro inválida.");
    if (Math.abs(Number(existing.amount) - amount) > 0.005) throw new UserError("Ese cobro ya se mandó al posnet con otro importe.");
    if (existing.provider_order_id) return orderStatus(admin, who.companyId, reference);
  }

  const { data: terminal } = await admin.from("payment_terminals").select("*").eq("id", String(body.terminalId ?? "")).eq("company_id", who.companyId).eq("active", true).maybeSingle();
  if (!terminal || terminal.provider !== "mp_point") throw new UserError("Esta caja no tiene un posnet asignado.");
  const token = await tokenFor(admin, who.companyId);

  if (!existing) {
    const { error } = await admin.from("pos_terminal_orders").insert({
      company_id: who.companyId, terminal_id: terminal.id, external_reference: reference, amount: Math.round(amount * 100) / 100, status: "created", created_by: who.userId
    });
    if (error) throw error;
  }
  const order = await mp(token, "POST", "/v1/orders", {
    type: "point",
    external_reference: reference,
    description: String(body.description ?? "Venta").slice(0, 150),
    expiration_time: "PT5M",
    transactions: { payments: [{ amount: amountText(amount) }] },
    config: { point: { terminal_id: terminal.terminal_id, print_on_terminal: "no_ticket" } }
  }, { "X-Idempotency-Key": reference });
  const s = summarize(order);
  await saveOrder(admin, reference, s);
  return { reference, accountId: terminal.account_id, ...s };
}

async function saveOrder(admin: SupabaseClient, reference: string, s: ReturnType<typeof summarize>) {
  await admin.from("pos_terminal_orders").update({
    ...(s.qrData ? { qr_data: s.qrData } : {}),
    provider_order_id: s.orderId || null,
    provider_payment_id: s.paymentId,
    status: s.status,
    status_detail: s.statusDetail,
    card_brand: s.cardBrand,
    card_last4: s.cardLast4,
    authorization_code: s.authorizationCode,
    updated_at: new Date().toISOString()
  }).eq("external_reference", reference);
}

async function loadOrderRow(admin: SupabaseClient, companyId: string, reference: unknown) {
  const ref = String(reference ?? "");
  if (!UUID.test(ref)) throw new UserError("Referencia del cobro inválida.");
  const { data: row } = await admin.from("pos_terminal_orders").select("*, payment_terminals(account_id)").eq("external_reference", ref).eq("company_id", companyId).maybeSingle();
  if (!row) throw new UserError("No encontré ese cobro.");
  return row;
}

async function orderStatus(admin: SupabaseClient, companyId: string, reference: unknown) {
  const row = await loadOrderRow(admin, companyId, reference);
  const accountId = row.payment_terminals?.account_id ?? null;
  if (!row.provider_order_id) return { reference: row.external_reference, accountId, orderId: "", status: row.status, statusDetail: row.status_detail, paymentId: null, qrData: row.qr_data ?? null };
  const token = await tokenFor(admin, companyId);
  const s = summarize(await mp(token, "GET", `/v1/orders/${encodeURIComponent(row.provider_order_id)}`));
  await saveOrder(admin, row.external_reference, s);
  return { reference: row.external_reference, accountId, ...s, qrData: s.qrData ?? row.qr_data ?? null };
}

async function cancel(admin: SupabaseClient, companyId: string, reference: unknown) {
  const row = await loadOrderRow(admin, companyId, reference);
  if (!row.provider_order_id) {
    await admin.from("pos_terminal_orders").update({ status: "canceled", updated_at: new Date().toISOString() }).eq("id", row.id);
    return { reference: row.external_reference, status: "canceled" };
  }
  const token = await tokenFor(admin, companyId);
  const s = summarize(await mp(token, "POST", `/v1/orders/${encodeURIComponent(row.provider_order_id)}/cancel`, undefined, {
    "X-Idempotency-Key": `${row.external_reference}-cancel`
  }));
  await saveOrder(admin, row.external_reference, s);
  return { reference: row.external_reference, ...s };
}

// ---------- QR de Mercado Pago (286) ----------

/** Solo letras y números (lo que acepta Mercado Pago en external_id). */
const alnum = (text: string) => text.replace(/[^A-Za-z0-9]/g, "");

/** external_id de la caja de Mercado Pago para una caja del sistema: único por sucursal y número de caja (≤ 40). */
export function qrExternalPosId(branchId: string, registerNo: number): string {
  return `PS${alnum(branchId).slice(0, 24)}C${registerNo}`.toUpperCase();
}

async function mpUserId(token: string): Promise<string> {
  const me = await mp(token, "GET", "/users/me");
  if (!me?.id) throw new UserError("Mercado Pago no devolvió el número de la cuenta.");
  return String(me.id);
}

async function qrStores(admin: SupabaseClient, companyId: string) {
  const token = await tokenFor(admin, companyId);
  const userId = await mpUserId(token);
  const data = await mp(token, "GET", `/users/${userId}/stores/search?limit=50`);
  const list: Row[] = data?.results ?? [];
  return {
    stores: list.map((s) => ({
      id: String(s.id),
      name: String(s.name ?? s.id),
      address: s.location?.address_line ? String(s.location.address_line) : null,
      externalId: s.external_id ? String(s.external_id) : null
    }))
  };
}

/** Latitud y longitud de una dirección (Mercado Pago las pide para crear el local). OpenStreetMap, sin clave. */
async function geocode(address: { street: string; number: string; city: string; state: string }): Promise<{ lat: number; lon: number }> {
  const q = new URLSearchParams({
    street: `${address.number} ${address.street}`, city: address.city, state: address.state, country: "Argentina", format: "json", limit: "1"
  });
  for (const params of [q, new URLSearchParams({ city: address.city, state: address.state, country: "Argentina", format: "json", limit: "1" })]) {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { "User-Agent": "PatagoniaOS/1.0 (alta de QR de Mercado Pago)" } });
    if (!res.ok) continue;
    const list = await res.json().catch(() => []);
    if (Array.isArray(list) && list[0]?.lat && list[0]?.lon) return { lat: Number(list[0].lat), lon: Number(list[0].lon) };
  }
  throw new UserError("No encontré esa dirección en el mapa: revisá la ciudad y la provincia.");
}

async function qrSetup(admin: SupabaseClient, who: { userId: string; companyId: string }, body: Row) {
  const branchId = String(body.branchId ?? "");
  const registerNo = Math.trunc(Number(body.registerNo ?? 1));
  const accountId = String(body.accountId ?? "");
  if (!UUID.test(branchId)) throw new UserError("Sucursal inválida.");
  if (!(registerNo >= 1 && registerNo <= 50)) throw new UserError("Número de caja inválido.");
  const { data: branch } = await admin.from("branches").select("id,name").eq("id", branchId).eq("company_id", who.companyId).maybeSingle();
  if (!branch) throw new UserError("Sucursal inválida.");
  const { data: account } = await admin.from("treasury_accounts").select("id,payment_method").eq("id", accountId).eq("company_id", who.companyId).maybeSingle();
  if (!account) throw new UserError("Elegí en qué cuenta entra la plata del QR.");
  if (account.payment_method === "cash") throw new UserError("El QR no puede entrar en una cuenta de efectivo.");
  const { data: point } = await admin.from("payment_terminals").select("id").eq("branch_id", branchId).eq("register_no", registerNo)
    .eq("provider", "mp_point").eq("active", true).eq("account_id", accountId).maybeSingle();
  if (point) throw new UserError("Esa cuenta ya la usa el posnet de esta caja: elegí otra para el QR.");

  const token = await tokenFor(admin, who.companyId);
  const externalPosId = qrExternalPosId(branchId, registerNo);

  // ¿Ya existe la caja en Mercado Pago (se configuró antes)? Se reusa.
  const found = await mp(token, "GET", `/pos?external_id=${encodeURIComponent(externalPosId)}`).catch(() => null);
  let pos: Row = found?.results?.[0] ?? null;
  if (!pos) {
    let storeId = String(body.storeId ?? "").trim();
    if (!storeId) {
      const a = body.address ?? {};
      const address = {
        street: String(a.street ?? "").trim(), number: String(a.number ?? "").trim(), city: String(a.city ?? "").trim(), state: String(a.state ?? "").trim()
      };
      if (!address.street || !address.number || !address.city || !address.state) throw new UserError("Completá calle, número, ciudad y provincia del local.");
      const { lat, lon } = await geocode(address);
      const userId = await mpUserId(token);
      const store = await mp(token, "POST", `/users/${userId}/stores`, {
        name: String(branch.name ?? "Local").slice(0, 60),
        external_id: `PS${alnum(branchId).slice(0, 30)}`.toUpperCase(),
        location: { street_number: address.number, street_name: address.street, city_name: address.city, state_name: address.state, latitude: lat, longitude: lon, reference: String(branch.name ?? "") }
      });
      storeId = String(store.id);
    }
    const name = `${alnum(String(branch.name ?? "Caja")).slice(0, 30) || "Caja"} caja ${registerNo}`;
    // Caja "pdv" (atendida, la maneja el sistema): el QR con el importe lo arma cada orden.
    pos = await mp(token, "POST", "/v2/pos", { name, store_id: storeId, external_id: externalPosId, config: { qr: { operating_mode: "pdv" } } },
      { "X-Idempotency-Key": `pos-${externalPosId}` });
  }

  await admin.from("payment_terminals").update({ active: false })
    .eq("branch_id", branchId).eq("register_no", registerNo).eq("provider", "mp_qr").eq("active", true).neq("terminal_id", externalPosId);
  const { data: row, error } = await admin.from("payment_terminals").upsert({
    company_id: who.companyId, branch_id: branchId, register_no: registerNo, provider: "mp_qr", terminal_id: externalPosId,
    name: pos?.name ? String(pos.name) : `QR caja ${registerNo}`, account_id: accountId, active: true
  }, { onConflict: "company_id,terminal_id" }).select("id").single();
  if (error) throw error;
  await admin.from("audit_log").insert({ company_id: who.companyId, user_id: who.userId, action: "pos.mp_qr_setup", entity_type: "payment_terminal", entity_id: row.id, new_data: { branchId, registerNo, externalPosId } });
  return { ok: true, id: row.id, externalPosId };
}

async function qrRemove(admin: SupabaseClient, who: { userId: string; companyId: string }, terminalId: unknown) {
  const { data, error } = await admin.from("payment_terminals").update({ active: false })
    .eq("id", String(terminalId ?? "")).eq("company_id", who.companyId).eq("provider", "mp_qr").select("id");
  if (error) throw error;
  if (!data?.length) throw new UserError("No encontré ese QR.");
  await admin.from("audit_log").insert({ company_id: who.companyId, user_id: who.userId, action: "pos.mp_qr_removed", entity_type: "payment_terminal", entity_id: String(terminalId) });
  return { ok: true };
}

async function qrCharge(admin: SupabaseClient, who: { userId: string; companyId: string }, body: Row) {
  const reference = String(body.reference ?? "");
  if (!UUID.test(reference)) throw new UserError("Referencia del cobro inválida.");
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) throw new UserError("Importe inválido para el QR.");

  const { data: existing } = await admin.from("pos_terminal_orders").select("*").eq("external_reference", reference).maybeSingle();
  if (existing) {
    if (existing.company_id !== who.companyId) throw new UserError("Referencia del cobro inválida.");
    if (Math.abs(Number(existing.amount) - amount) > 0.005) throw new UserError("Ese QR ya se pidió con otro importe.");
    if (existing.provider_order_id) return orderStatus(admin, who.companyId, reference);
  }

  const { data: terminal } = await admin.from("payment_terminals").select("*").eq("id", String(body.terminalId ?? "")).eq("company_id", who.companyId)
    .eq("provider", "mp_qr").eq("active", true).maybeSingle();
  if (!terminal) throw new UserError("Esta caja no tiene el QR de Mercado Pago configurado.");
  const token = await tokenFor(admin, who.companyId);

  if (!existing) {
    const { error } = await admin.from("pos_terminal_orders").insert({
      company_id: who.companyId, terminal_id: terminal.id, external_reference: reference, amount: Math.round(amount * 100) / 100, status: "created", created_by: who.userId
    });
    if (error) throw error;
  }
  const order = await mp(token, "POST", "/v1/orders", {
    type: "qr",
    external_reference: reference,
    description: String(body.description ?? "Venta").slice(0, 150),
    total_amount: amountText(amount),
    expiration_time: "PT10M",
    config: { qr: { external_pos_id: terminal.terminal_id, mode: "dynamic" } },
    transactions: { payments: [{ amount: amountText(amount) }] }
  }, { "X-Idempotency-Key": reference });
  const s = summarize(order);
  await saveOrder(admin, reference, s);
  return { reference, accountId: terminal.account_id, ...s };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Método no permitido" }, 405);
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  try {
    const body = await req.json().catch(() => ({}));
    const who = await caller(req, admin);
    switch (body.action) {
      case "status":
        requireAdmin(who.role);
        return jsonResponse(await status(admin, who.companyId));
      case "save_token":
        requireAdmin(who.role);
        return jsonResponse(await saveToken(admin, who.companyId, who.userId, body.token));
      case "delete_token":
        requireAdmin(who.role);
        return jsonResponse(await deleteToken(admin, who.companyId, who.userId));
      case "list_terminals":
        requireAdmin(who.role);
        requireSupermercado(who);
        return jsonResponse(await listTerminals(admin, who.companyId));
      case "setup_terminal":
        requireAdmin(who.role);
        requireSupermercado(who);
        return jsonResponse(await setupTerminal(admin, who.companyId, body.terminalId));
      case "charge":
        requireSupermercado(who);
        return jsonResponse(await charge(admin, who, body));
      case "qr_stores":
        requireAdmin(who.role);
        requireQr(who);
        return jsonResponse(await qrStores(admin, who.companyId));
      case "qr_setup":
        requireAdmin(who.role);
        requireQr(who);
        return jsonResponse(await qrSetup(admin, who, body));
      case "qr_remove":
        requireAdmin(who.role);
        return jsonResponse(await qrRemove(admin, who, body.terminalId));
      case "qr_charge":
        requireQr(who);
        return jsonResponse(await qrCharge(admin, who, body));
      case "order_status":
        return jsonResponse(await orderStatus(admin, who.companyId, body.reference));
      case "cancel":
        return jsonResponse(await cancel(admin, who.companyId, body.reference));
      default:
        return jsonResponse({ error: "Acción desconocida" }, 400);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error inesperado";
    if (!(err instanceof UserError)) console.error("mp-point", err);
    // 200 con error: así supabase-js le entrega el texto a la pantalla.
    return jsonResponse({ error: message });
  }
});
