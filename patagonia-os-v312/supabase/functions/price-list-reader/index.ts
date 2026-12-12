// "Cargar desde una foto de la lista de precios" (Importar → Productos).
// Recibe la foto (o el PDF) de la lista de precios de un negocio — impresa,
// escrita a mano, una pizarra o la planilla de otro sistema — y devuelve los
// productos con su precio. NO guarda nada: la web arma la vista previa de
// Importar y la persona revisa y toca "Importar" (import_products, como siempre).
//
// Es la herramienta de la oferta "te lo dejamos andando": el cliente manda la
// foto de su lista y el sistema queda cargado sin tipear producto por producto.
//
// No lee datos del negocio: solo la imagen que manda la persona. Los códigos
// los pone la web (price-list-photo.ts), con los productos que ya tiene cargados.
//
// Comparte el tope diario con "Leer factura con foto" (bump_invoice_reader_usage),
// así no hizo falta una migración nueva.
// Secreto necesario: ANTHROPIC_API_KEY (el mismo del chat de ayuda).
// Se despliega sola desde GitHub (publicar.yml despliega todas las funciones).

import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");

const MODEL = "claude-opus-5-5";
const DAILY_LIMIT_PER_COMPANY = 60;
const MAX_BASE64_CHARS = 9_000_000;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
// Los mismos que pueden usar import_products (migración 174).
const IMPORT_ROLES = ["owner", "admin"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

const INSTRUCTIONS = `Leés listas de precios de comercios argentinos (carnicerías, pollerías, almacenes, verdulerías, fiambrerías, kioscos): listas impresas, escritas a mano, pizarras, carteles, fotos de pantalla de otro sistema o planillas. Extraé cada producto con su precio de venta al público, tal como figura.

Reglas:
- items: un renglón por cada producto con precio. name = el nombre del producto, prolijo (primera letra en mayúscula, el resto como se lee normalmente, sin abreviaturas raras si se entienden: "Asado de tira", "Milanesa de nalga", "Leche entera 1 L"). No agregues palabras que no estén.
- code: el código, PLU o número del producto SOLO si la lista lo muestra al lado del producto. Si no hay, vacío. No inventes códigos.
- price: el precio de venta en pesos, como número. Si hay varios precios (ej. minorista y mayorista, efectivo y tarjeta, por kg y por media res), usá el de venta al público minorista por kg o por unidad, y anotá en warnings qué otro precio había.
- unit: "kg" si el precio es por kilo (carnes, fiambres al corte, verduras sueltas, "x kg", "el kilo"), "unit" si es por unidad, paquete, docena, maple, botella, bandeja o pieza. En una carnicería, si no dice nada, las carnes van por kg.
- category: el rubro o título de la sección donde está el producto en la lista ("Vacuno", "Cerdo", "Pollo", "Embutidos", "Almacén", "Lácteos"…). Si la lista no tiene secciones, poné una categoría obvia corta según el producto, o vacío si no es obvia.
- Números: en Argentina el punto separa miles y la coma decimales ("12.500" = 12500, "1.234,50" = 1234.5). Devolvé números normales.
- Si un producto está tachado con otro precio al lado, usá el precio nuevo.
- No inventes productos ni precios. Si algo no se lee con seguridad, ponelo igual con tu mejor lectura y explicalo en warnings (en castellano, corto, ej. "No se lee bien el precio de Vacío").
- Si un producto no tiene precio, no lo pongas en items y nombralo en warnings.
- Si la imagen no es una lista de precios, devolvé items vacío y explicalo en warnings.`;

const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items", "warnings"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["code", "name", "price", "unit", "category"],
        properties: {
          code: { type: "string" },
          name: { type: "string" },
          price: { type: "number" },
          unit: { type: "string", enum: ["kg", "unit"] },
          category: { type: "string" }
        }
      }
    },
    warnings: { type: "array", items: { type: "string" } }
  }
};

const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Método no permitido" }, 405);

  try {
    if (!anthropic) return jsonResponse({ error: "La lectura de fotos todavía no está activada." }, 503);

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonResponse({ error: "Falta autenticación" }, 401);

    const callerClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data: callerAuth, error: callerAuthErr } = await callerClient.auth.getUser();
    if (callerAuthErr || !callerAuth.user) return jsonResponse({ error: "Usuario no autenticado" }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: profile } = await admin
      .from("profiles")
      .select("company_id,active,role")
      .eq("id", callerAuth.user.id)
      .maybeSingle();
    if (!profile || !profile.active) return jsonResponse({ error: "Perfil inválido" }, 403);
    if (!IMPORT_ROLES.includes(profile.role)) {
      return jsonResponse({ error: "Solo el dueño o un administrador pueden cargar productos desde una foto." }, 403);
    }
    const { data: company } = await admin.from("companies").select("active").eq("id", profile.company_id).maybeSingle();
    if (!company?.active) return jsonResponse({ error: "Empresa inactiva" }, 403);

    const body = await req.json().catch(() => null) as { data?: unknown; media_type?: unknown } | null;
    const data = typeof body?.data === "string" ? body.data.replace(/\s/g, "") : "";
    const mediaType = typeof body?.media_type === "string" ? body.media_type : "";
    if (!data) return jsonResponse({ error: "No llegó la foto." }, 400);
    if (data.length > MAX_BASE64_CHARS) return jsonResponse({ error: "El archivo es muy grande. Probá con una foto o un PDF más chico." }, 413);
    const isPdf = mediaType === "application/pdf";
    const isImage = (IMAGE_TYPES as readonly string[]).includes(mediaType);
    if (!isPdf && !isImage) return jsonResponse({ error: "Mandá una foto (JPG o PNG) o un PDF." }, 400);

    const { data: allowed, error: usageErr } = await admin.rpc("bump_invoice_reader_usage", {
      p_company_id: profile.company_id,
      p_limit: DAILY_LIMIT_PER_COMPANY
    });
    if (usageErr) throw new Error(usageErr.message);
    if (!allowed) return jsonResponse({ error: `Llegaron al límite de ${DAILY_LIMIT_PER_COMPANY} fotos leídas hoy. Probá mañana.` }, 429);

    const fileBlock = isPdf
      ? { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data } }
      : { type: "image" as const, source: { type: "base64" as const, media_type: mediaType as (typeof IMAGE_TYPES)[number], data } };

    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 32000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
      system: INSTRUCTIONS,
      messages: [{ role: "user", content: [fileBlock, { type: "text", text: "Extraé los productos y precios de esta lista." }] }]
    } as never) as unknown as { stop_reason: string; content: { type: string; text?: string }[] };

    if (response.stop_reason === "refusal") return jsonResponse({ error: "No se pudo leer esta foto. Probá con otra." }, 422);
    if (response.stop_reason === "max_tokens") return jsonResponse({ error: "La lista es muy larga para leerla de una vez. Sacale fotos por partes (una por hoja) y subilas juntas." }, 422);
    const text = response.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    let list: unknown;
    try {
      list = JSON.parse(text);
    } catch {
      throw new Error("La respuesta no es JSON");
    }
    return jsonResponse({ list });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) {
      return jsonResponse({ error: "Hay muchas lecturas al mismo tiempo. Probá de nuevo en un minuto." }, 503);
    }
    if (err instanceof Anthropic.BadRequestError) {
      console.error("price-list-reader bad request:", err.message);
      return jsonResponse({ error: "No se pudo leer ese archivo. Probá con otra foto, más derecha y con buena luz." }, 422);
    }
    console.error("price-list-reader error:", err);
    return jsonResponse({ error: "No pude leer la lista en este momento. Probá de nuevo en un rato." }, 500);
  }
});
