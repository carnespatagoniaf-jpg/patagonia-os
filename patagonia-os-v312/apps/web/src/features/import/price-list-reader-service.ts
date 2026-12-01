import { supabase } from "../../lib/supabase";
import { blobToBase64, shrinkImage } from "../purchases/invoice-reader-service";
import { parseReadPriceList, type ReadPriceList } from "./price-list-photo";

/** Las listas suelen tener letra chica: se manda un poco más grande que una factura. */
const MAX_SIDE = 2600;
const MAX_PDF_BYTES = 6 * 1024 * 1024;

/**
 * Manda la foto o el PDF de una lista de precios a la Edge Function
 * price-list-reader y devuelve los productos que dice. No guarda nada.
 */
export async function readPriceListFile(file: File): Promise<ReadPriceList> {
  if (!supabase) throw new Error("La lectura de fotos necesita estar conectado al sistema.");

  let payload: { data: string; media_type: string };
  if (file.type === "application/pdf") {
    if (file.size > MAX_PDF_BYTES) throw new Error(`El PDF "${file.name}" es muy grande (más de 6 MB).`);
    payload = { data: await blobToBase64(file), media_type: "application/pdf" };
  } else if (file.type.startsWith("image/") || file.type === "") {
    const image = await shrinkImage(file, MAX_SIDE);
    payload = { data: image.data, media_type: image.mediaType };
  } else {
    throw new Error(`"${file.name}" no es una foto ni un PDF.`);
  }

  const { data, error } = await supabase.functions.invoke("price-list-reader", { body: payload });
  if (error) {
    let message = "No se pudo leer la foto. Probá de nuevo.";
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const body = await context.json();
        if (body?.error) message = body.error;
      } catch {
        // respuesta sin JSON: queda el mensaje genérico
      }
    }
    throw new Error(message);
  }
  return parseReadPriceList((data as { list?: unknown } | null)?.list);
}
