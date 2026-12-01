import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { fitSize, offImage } from "./product-photos";

// Fotos de los productos (migración 268): subirlas (bucket público 'product-images', carpeta de la empresa) o traerlas
// por código de barras de Open Food Facts (base pública y libre de productos). Se guardan con set_product_images.

const BUCKET = "product-images";

export async function listProductImages(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!supabase) return out;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.rpc("product_images").range(from, from + 999);
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") return out; // base sin la 268
      throw toError(error);
    }
    for (const r of (data ?? []) as Array<{ product_id: string; image_url: string }>) out.set(r.product_id, r.image_url);
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function setProductImages(items: Array<{ productId: string; url: string | null }>): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  let total = 0;
  for (let i = 0; i < items.length; i += 500) {
    const { data, error } = await supabase.rpc("set_product_images", { p_items: items.slice(i, i + 500).map((x) => ({ product_id: x.productId, url: x.url })) });
    if (error) throw toError(error);
    total += Number(data ?? 0);
  }
  return total;
}

/** Achica la foto a 600 px (JPEG) en el navegador antes de subirla. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const { width, height } = fitSize(bitmap.width, bitmap.height, 600);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No se pudo preparar la foto.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No se pudo preparar la foto."))), "image/jpeg", 0.85));
}

/** Sube la foto de un producto y la deja como su foto. Devuelve la dirección pública. */
export async function uploadProductImage(companyId: string, productId: string, file: File): Promise<string> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  if (!/^image\//.test(file.type)) throw new Error("Elegí una foto (JPG, PNG o WEBP).");
  const blob = await shrink(file);
  const path = `${companyId}/${productId}-${Date.now()}.jpg`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw new Error(error.message || "No se pudo subir la foto.");
  const url = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  await setProductImages([{ productId, url }]);
  return url;
}

/** La foto de un código de barras en Open Food Facts; null si no la tiene. */
export async function findOffImage(barcode: string, signal?: AbortSignal): Promise<string | null> {
  const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=image_front_url,image_url,image_front_small_url`, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Open Food Facts respondió ${res.status}`);
  return offImage(await res.json());
}
