// Padrones de Ingresos Brutos (Supermercado, etapa 6a, migración 257). Lógica pura.
//
// Cada provincia publica su padrón con un formato propio (ARBA, AGIP, etc.) y lo cambia de vez en cuando. En vez de
// atar el sistema a un formato, cada renglón se lee buscando: el CUIT (11 números), las fechas (DDMMAAAA o DD/MM/AAAA;
// con tres fechas, la primera es la de publicación y las otras dos "desde/hasta") y la alícuota (número con coma o
// punto entre 0 y 20). La pantalla muestra una vista previa para confirmar que se leyó bien antes de cargar.
// Solo se guardan los CUIT de los clientes de la empresa: los padrones enteros tienen millones de renglones.

export interface PadronRow {
  cuit: string;
  rate: number;
  validFrom: string;
  validTo: string;
}

const isoFromDate = (s: string): string | null => {
  const m = /^(\d{2})\/?(\d{2})\/?(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const [, d, mo, y] = m;
  const n = Number;
  if (n(mo) < 1 || n(mo) > 12 || n(d) < 1 || n(d) > 31 || n(y) < 2000) return null;
  return `${y}-${mo}-${d}`;
};

/**
 * Campos del renglón. Con ";", "|" o tabulación se separa por eso (la coma queda como decimal: "2,50"). Si solo hay
 * comas, la coma separa campos y también puede ser decimal: "3,00" se vuelve a juntar (un número corto seguido de uno
 * de hasta 4 cifras que no es fecha ni CUIT).
 */
function splitFields(line: string): string[] {
  if (/[;|\t]/.test(line)) return line.split(/[;|\t]/).map((f) => f.trim());
  const parts = line.split(",").map((f) => f.trim());
  const out: string[] = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (prev !== undefined && /^\d{1,2}$/.test(prev) && /^\d{1,4}$/.test(p)) out[out.length - 1] = `${prev},${p}`;
    else out.push(p);
  }
  return out;
}

/** Un renglón del padrón, en cualquier formato separado por ; , | o tabulación. null si no se reconoce. */
export function parsePadronLine(line: string): PadronRow | null {
  const fields = splitFields(line);
  const cuit = fields.find((f) => /^\d{11}$/.test(f.replace(/-/g, "")))?.replace(/-/g, "");
  if (!cuit) return null;
  const dates = fields.map(isoFromDate).filter((d): d is string => d !== null);
  if (dates.length < 2) return null;
  const [validFrom, validTo] = dates.length >= 3 ? [dates[dates.length - 2], dates[dates.length - 1]] : [dates[0], dates[1]];
  const rateField = fields.find((f) => /^\d{1,2}[,.]\d{1,4}$/.test(f) && f.replace(/-/g, "") !== cuit);
  if (!rateField) return null;
  const rate = Number(rateField.replace(",", "."));
  if (!Number.isFinite(rate) || rate < 0 || rate > 20 || validTo < validFrom) return null;
  return { cuit, rate, validFrom, validTo };
}

/** Lee el archivo entero y se queda solo con los CUIT pedidos (los de los clientes). */
export function readPadron(text: string, onlyCuits: ReadonlySet<string>): { rows: PadronRow[]; read: number; skipped: number } {
  const rows: PadronRow[] = [];
  let read = 0;
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = parsePadronLine(line);
    if (!row) {
      skipped += 1;
      continue;
    }
    read += 1;
    if (onlyCuits.has(row.cuit)) rows.push(row);
  }
  return { rows, read, skipped };
}

export const cuitDigits = (raw: string | null | undefined) => (raw ?? "").replace(/\D/g, "");

/**
 * Percepción de una factura: base (neto o total, según la provincia) × alícuota del cliente, si la base llega al
 * mínimo. Redondeada a centavos. Sin alícuota en el padrón: la alícuota por defecto de la provincia (o nada).
 * OJO: las reglas exactas (base, mínimo, a quién se le percibe) las confirma el contador antes de usarlo en facturas.
 */
export function perceptionFor(
  invoice: { net: number; total: number },
  setting: { minBase: number; baseKind: "neto" | "total"; defaultRate: number | null },
  padronRate: number | null
): { base: number; rate: number; amount: number } | null {
  const rate = padronRate ?? setting.defaultRate;
  if (rate === null || rate <= 0) return null;
  const base = setting.baseKind === "neto" ? invoice.net : invoice.total;
  if (base < setting.minBase || base <= 0) return null;
  return { base: Math.round(base * 100) / 100, rate, amount: Math.round(base * rate) / 100 };
}
