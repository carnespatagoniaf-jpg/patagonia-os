// App de celular (apps/mobile, Capacitor): la app abre esta misma página y le agrega `window.Capacitor`
// con los plugins nativos. En la web y en la PC no existe, así que todo esto queda apagado.

type ScanResult = { barcodes: { rawValue?: string; displayValue?: string }[] };
type BarcodePlugin = {
  scan(options?: { formats?: string[] }): Promise<ScanResult>;
  isGoogleBarcodeScannerModuleAvailable?(): Promise<{ available: boolean }>;
  installGoogleBarcodeScannerModule?(): Promise<void>;
};
type CapacitorGlobal = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: Record<string, unknown>;
};

function capacitor(): CapacitorGlobal | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
}

/** true solo adentro de la app de Android o iPhone. */
export function isNativeApp(): boolean {
  return Boolean(capacitor()?.isNativePlatform?.());
}

export function nativePlatform(): string {
  return capacitor()?.getPlatform?.() ?? "web";
}

function barcodePlugin(): BarcodePlugin | undefined {
  return capacitor()?.Plugins?.BarcodeScanner as BarcodePlugin | undefined;
}

export function canScanWithCamera(): boolean {
  return isNativeApp() && Boolean(barcodePlugin());
}

export class ScannerNotReadyError extends Error {}

/**
 * Abre la cámara y devuelve el código leído (o null si la persona cerró sin escanear).
 * En Android el lector de Google se baja la primera vez: si todavía no está, lo pide y avisa con ScannerNotReadyError.
 */
export async function scanBarcodeWithCamera(): Promise<string | null> {
  const plugin = barcodePlugin();
  if (!plugin) throw new Error("La cámara solo se puede usar desde la app.");
  if (nativePlatform() === "android" && plugin.isGoogleBarcodeScannerModuleAvailable) {
    const { available } = await plugin.isGoogleBarcodeScannerModuleAvailable();
    if (!available) {
      // No se espera: la descarga puede tardar (o no terminar sin internet) y la persona tiene que ver el aviso ya.
      void plugin.installGoogleBarcodeScannerModule?.().catch(() => undefined);
      throw new ScannerNotReadyError("Se está bajando el lector de códigos. Probá de nuevo en unos segundos.");
    }
  }
  try {
    const { barcodes } = await plugin.scan();
    const first = barcodes[0];
    return (first?.rawValue ?? first?.displayValue ?? "").trim() || null;
  } catch (e) {
    // Cerrar el lector sin escanear no es un error.
    if (/cancel/i.test(String((e as { message?: string })?.message ?? e))) return null;
    throw e;
  }
}

const SCAN_HINT = /escane|c[oó]digo|barra|etiqueta/i;

/** ¿Este campo es para escanear? Se marca con data-scan, o se reconoce por el texto que lo acompaña. */
export function isScanField(el: { tagName: string; type?: string; readOnly?: boolean; disabled?: boolean; dataset?: Record<string, string | undefined>; placeholder?: string; labelText?: string; ariaLabel?: string; title?: string }): boolean {
  if (el.tagName !== "INPUT") return false;
  if (el.readOnly || el.disabled) return false;
  if (el.dataset?.scan === "off") return false;
  if (el.dataset?.scan !== undefined) return true;
  const type = (el.type ?? "text").toLowerCase();
  if (!["text", "search", "tel", "number", ""].includes(type)) return false;
  return [el.placeholder, el.labelText, el.ariaLabel, el.title].some((t) => Boolean(t && SCAN_HINT.test(t)));
}
