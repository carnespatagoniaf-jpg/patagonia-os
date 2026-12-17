import { checkStandardCatalog, isItemBarcodeFormat, type ItemBarcodeFormat } from "../sale/standard-item-barcode";

/** Debe provenir del equipo y de su transporte, no del formato de etiqueta ni solo del modelo elegido en la UI. */
export interface BarcodeDeviceIdentity {
  model: string;
  firmware: string;
  /** Identidad de la unidad en esta conexión; el adaptador debe acotar todas sus operaciones a ella. */
  binding: string;
}

export interface ItemBarcodeSettings {
  format: ItemBarcodeFormat;
  /** La misma distribución de dígitos también puede representar importe. */
  payload: "grams" | "other";
  /** El código se imprime por artículo. No basta con imprimir un único código de TOTAL. */
  printsItemBarcode: boolean;
}

export interface ItemBarcodePort {
  identify(): Promise<BarcodeDeviceIdentity | null>;
  /** Normaliza la configuración efectiva. Devuelve null si no puede certificarla, incluso por reglas por PLU. */
  read(expected: BarcodeDeviceIdentity): Promise<ItemBarcodeSettings | null>;
  /** Solo devuelve true para una escritura respaldada para este modelo, firmware y formato. */
  canWrite(expected: BarcodeDeviceIdentity, format: ItemBarcodeFormat): boolean;
  /** Debe cambiar solo el formato de artículo y negarse si cambió la unidad conectada. */
  write(expected: BarcodeDeviceIdentity, format: ItemBarcodeFormat): Promise<void>;
}

export type ProvisionResult =
  | { status: "incompatible_catalog"; invalid: string[]; collisions: string[] }
  | { status: "invalid_format" | "identity_mismatch" | "unreadable" | "unsupported" }
  | { status: "already_configured" }
  | { status: "configured"; previous: ItemBarcodeSettings }
  | { status: "unverified_write"; previous: ItemBarcodeSettings };

function sameDevice(expected: BarcodeDeviceIdentity, found: BarcodeDeviceIdentity | null): boolean {
  return !!found && !!expected.model && !!expected.firmware && !!expected.binding &&
    expected.model === found.model && expected.firmware === found.firmware && expected.binding === found.binding;
}

function matchesFormat(settings: ItemBarcodeSettings | null, format: ItemBarcodeFormat): boolean {
  return !!settings && settings.printsItemBarcode && settings.payload === "grams" && settings.format.prefix === format.prefix &&
    settings.format.pluDigits === format.pluDigits && settings.format.gramsDigits === format.gramsDigits;
}

/** Se llama al conectar en el piloto, no al escanear. Sin adaptador verificado no se activa en equipos reales. */
export async function provisionItemBarcode(
  port: ItemBarcodePort,
  expected: BarcodeDeviceIdentity,
  format: ItemBarcodeFormat,
  catalogCodes: readonly string[],
): Promise<ProvisionResult> {
  if (!isItemBarcodeFormat(format)) return { status: "invalid_format" };
  const { invalid, collisions } = checkStandardCatalog(format, catalogCodes);
  if (invalid.length || collisions.length) return { status: "incompatible_catalog", invalid, collisions };

  let previous: ItemBarcodeSettings;
  try {
    if (!sameDevice(expected, await port.identify())) return { status: "identity_mismatch" };
    const current = await port.read(expected);
    if (!sameDevice(expected, await port.identify())) return { status: "identity_mismatch" };
    if (!current) return { status: "unreadable" };
    if (matchesFormat(current, format)) return { status: "already_configured" };
    if (!port.canWrite(expected, format)) return { status: "unsupported" };
    previous = { ...current, format: { ...current.format } };
  } catch {
    return { status: "unreadable" };
  }

  try {
    await port.write(expected, format);
    if (sameDevice(expected, await port.identify())) {
      const readBack = await port.read(expected);
      if (sameDevice(expected, await port.identify()) && matchesFormat(readBack, format)) {
        return { status: "configured", previous };
      }
    }
  } catch {
    // Una respuesta perdida no prueba que la escritura haya fallado. No repetir automáticamente.
  }
  return { status: "unverified_write", previous };
}