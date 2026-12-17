import { withCheckDigit } from "../sale/label-template";
import { matchesStandardLabel, type ItemBarcodeFormat } from "../sale/standard-item-barcode";
import { buildKretzWeight255, buildSystelWeighedFormat, readKretzFormat, readSystelWeighedFormat } from "./standard-native-format";
import { provisionItemBarcode, type BarcodeDeviceIdentity, type ItemBarcodePort } from "./provision-item-barcode";

// Prefijo de ensayo, NO reservado ni aprobado para usar con clientes.
export const BENCH_FORMAT: ItemBarcodeFormat = Object.freeze({ prefix: "29", pluDigits: 5, gramsDigits: 5 });
export const BENCH_GRAMS = 215;
export type BenchBrand = "Kretz" | "Systel";
const KEY = "patagonia-dev-balanza-255";

export function benchPermitted(dev: boolean, mode: string, optIn: unknown, hasDatabase: boolean): boolean {
  return dev && mode === "demo" && optIn === "1" && !hasDatabase;
}

export function benchFormatForCheckout(enabled: boolean, branchId: string | null, storage?: Pick<Storage, "getItem">) {
  if (!enabled) return null;
  try {
    return (storage ?? sessionStorage).getItem(KEY) === JSON.stringify([branchId, BENCH_FORMAT]) ? BENCH_FORMAT : null;
  } catch {
    return null;
  }
}

export function setBenchEnabled(branchId: string | null, enabled: boolean, storage?: Pick<Storage, "setItem" | "removeItem">) {
  const target = storage ?? sessionStorage;
  if (enabled) target.setItem(KEY, JSON.stringify([branchId, BENCH_FORMAT]));
  else target.removeItem(KEY);
}

/** Equipos de ensayo independientes. No abren un puerto ni hacen solicitudes. */
export function createBenchScale(brand: BenchBrand) {
  const identity: BarcodeDeviceIdentity = { model: brand, firmware: "simulado", binding: `local:${brand}` };
  let weighed = brand === "Kretz" ? "2002101" : "20PPPPIIIIII";
  let writes = 0;
  const decode = () => brand === "Kretz" ? readKretzFormat(weighed, true) : readSystelWeighedFormat(weighed, true);
  const encode = (format: ItemBarcodeFormat) =>
    brand === "Kretz" ? buildKretzWeight255(weighed, format) : buildSystelWeighedFormat(format);
  const port: ItemBarcodePort = {
    identify: async () => identity,
    read: async () => decode(),
    canWrite: (_, format) => encode(format) !== null,
    write: async (expected, format) => {
      const value = encode(format);
      if (expected.binding !== identity.binding || !value) throw new Error("El equipo no acepta este formato.");
      weighed = value;
      writes++;
    },
  };
  return {
    async connect(catalogCodes: readonly string[]) {
      return provisionItemBarcode(port, identity, BENCH_FORMAT, catalogCodes);
    },
    print(plu: number, grams: number) {
      const settings = decode();
      if (!settings || settings.payload !== "grams") return null;
      const { prefix, pluDigits, gramsDigits } = settings.format;
      if (!Number.isSafeInteger(plu) || !Number.isSafeInteger(grams) || plu <= 0 || grams <= 0 ||
          String(plu).length > pluDigits || String(grams).length > gramsDigits) return null;
      const code = withCheckDigit(prefix + String(plu).padStart(pluDigits, "0") + String(grams).padStart(gramsDigits, "0"));
      return matchesStandardLabel(code, BENCH_FORMAT, 31000, { plu, grams }) ? code : null;
    },
    writes: () => writes,
  };
}