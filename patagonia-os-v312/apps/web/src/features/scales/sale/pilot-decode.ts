import type { Product } from "@patagonia/domain";
import { decodeScaleCode, isWeighed, itemFormat, type DecodedScan } from "./profile";
import { addScannedItem, emptyPaper, type PaperItem } from "./paper";
import type { ScaleSetup } from "./scale-sale-service";
import { fieldLength, parseTemplate, readFields } from "./label-template";

export type PilotScale = ScaleSetup & { name: string; revision: number; amountDecimalsByKind?: Partial<Record<SampleKind, number>>; unitDivisor?: 1 | 1000; totalMode: "items" | "charge" };
export type PilotCandidate = {
  setup: PilotScale;
  effect:
    | { kind: "item"; item: PaperItem & { productId: string }; unitPrice: number }
    | { kind: "total"; amount: number; articles: number | null };
};
export type PilotResolution =
  | { kind: "not_scale" }
  | { kind: "blocked"; reason: string }
  | { kind: "match"; choice: PilotCandidate }
  | { kind: "choose"; choices: PilotCandidate[] };

function effectKey(c: PilotCandidate): string {
  const e = c.effect;
  return JSON.stringify(e.kind === "total"
    ? ["total", c.setup.totalMode, e.amount, e.articles]
    : ["product", e.item.productId, e.item.unit, e.item.quantity, e.unitPrice, /kretz/i.test(c.setup.profile.brand) ? e.item.amount : null]);
}

/** Acota cada coincidencia al PLU real de ese equipo. Un TOTAL reservado de Kretz (p. ej. 22998)
 * comparte prefijo con artículos, pero no se interpreta como artículo si el PLU no existe. */
function decodePilotCode(raw: string, setup: PilotScale): DecodedScan {
  const { profile, unitDivisor, amountDecimalsByKind } = setup;
  const totalTemplate = parseTemplate(profile.totalFormat);
  const totalMatches = totalTemplate && readFields(raw, totalTemplate);
  const formats = new Map<string | null, { template: NonNullable<ReturnType<typeof parseTemplate>>; fields: NonNullable<ReturnType<typeof readFields>> } | null>();
  const matches = profile.catalog.flatMap((item) => {
    const format = itemFormat(item, profile);
    if (!formats.has(format)) {
      const template = parseTemplate(format);
      const fields = template && readFields(raw, template);
      formats.set(format, template && fields ? { template, fields } : null);
    }
    const match = formats.get(format);
    return match?.fields.P === item.code ? [{ item, ...match }] : [];
  });
  if (totalMatches && !matches.length) return decodeScaleCode(raw, { ...profile, amountDecimals: amountDecimalsByKind?.total ?? profile.amountDecimals,
    catalog: [], weighedFormat: null, unitFormat: null });
  if (matches.length > 1 || (matches.length && totalMatches)) {
    return { kind: "error", reason: "el mismo equipo puede interpretar el código de más de una forma; verificá el perfil antes de vender" };
  }
  if (!matches.length) return decodeScaleCode(raw, profile);
  const { item, template, fields } = matches[0];
  if (template && fields.I !== undefined && (fields.I === 0 || fields.I === 10 ** fieldLength(template, "I") - 1))
    return { kind: "error", reason: "el importe no está representado en el código; revisá el papel" };
  const decimals = amountDecimalsByKind?.[isWeighed(item.saleType) ? "weighed" : "unit"] ?? profile.amountDecimals;
  const result = decodeScaleCode(raw, { ...profile, amountDecimals: decimals, totalFormat: null, catalog: [item],
    weighedFormat: isWeighed(item.saleType) ? profile.weighedFormat : null,
    unitFormat: isWeighed(item.saleType) ? null : profile.unitFormat });
  if (result.kind !== "item") return result;
  const units = item.saleType === "U" && unitDivisor && fields.C !== undefined ? fields.C / unitDivisor : null;
  return { ...result,
    quantity: units === null ? result.quantity : Number.isInteger(units) && units > 0 ? units : null,
    ...(fields.I === undefined ? {} : { amount: fields.I / 10 ** decimals }),
  };
}

export function resolvePilotScale(raw: string, profiles: PilotScale[], products: Product[]): PilotResolution {
  const choices: PilotCandidate[] = [];
  const failures: string[] = [];
  for (const setup of profiles.filter((s) => s.active).sort((a, b) => a.profile.scaleKey.localeCompare(b.profile.scaleKey))) {
    const decoded = decodePilotCode(raw, setup);
    if (decoded.kind === "not_scale") continue;
    if (decoded.kind === "total") {
      if (decoded.amount > 0) choices.push({ setup, effect: { kind: "total", amount: decoded.amount, articles: decoded.articles } });
      else failures.push(`${setup.name}: el TOTAL no indica un importe mayor que cero.`);
      continue;
    }
    if (decoded.kind === "error") {
      failures.push(`${setup.name}: ${decoded.reason}.`);
      continue;
    }
    if (decoded.item?.saleType !== "U" && decoded.quantity !== null && decoded.quantity > 31) {
      failures.push(`${setup.name}: la etiqueta supera los 31 kg.`);
      continue;
    }
    const result = addScannedItem(emptyPaper(), decoded, setup.links, products);
    if (!result.ok || !result.item.productId) {
      failures.push(`${setup.name}: ${result.ok ? "es una venta libre; cargala a mano con el importe del papel." : result.reason}`);
      continue;
    }
    const item = { ...result.item, productId: result.item.productId };
    const retail = products.find((p) => p.id === item.productId)?.priceRetail ?? 0;
    const unitPrice = /kretz/i.test(setup.profile.brand) && item.amount !== null ? item.amount / item.quantity : retail > 0 ? retail : item.prices[0] ?? 0;
    choices.push({ setup, effect: { kind: "item", item, unitPrice } });
  }
  if (!choices.length) return failures.length ? { kind: "blocked", reason: failures.join(" ") } : { kind: "not_scale" };
  if (choices.every((c) => effectKey(c) === effectKey(choices[0]))) return { kind: "match", choice: choices[0] };
  return { kind: "choose", choices };
}

export type SampleKind = "weighed" | "unit" | "total";
export interface LabelSample { barcode: string; plu?: number; quantity?: number; amount?: number; articles?: number; scaleNumber?: number }

export function verifyTemplates(kind: SampleKind, templates: string[], samples: LabelSample[], decimals: number): string[] {
  if (!samples.length) return [];
  return [...new Set(templates)].filter((format) => {
    const parsed = parseTemplate(format);
    if (!parsed || (kind === "total" ? !parsed.fields.I || parsed.fields.P : !parsed.fields.P || !(parsed.fields.C || parsed.fields.I))) return false;
    return samples.every((s) => {
      const f = readFields(s.barcode, parsed);
      if (!f) return false;
      if (kind !== "total" && f.P !== s.plu) return false;
      if (f.C !== undefined && (s.quantity === undefined || (kind === "weighed" ? f.C !== Math.round(s.quantity * 1000) : f.C !== s.quantity && f.C !== s.quantity * 1000))) return false;
      if (f.A !== undefined && s.articles !== undefined && f.A !== s.articles) return false;
      if (f.B !== undefined && s.scaleNumber !== undefined && f.B !== s.scaleNumber) return false;
      return f.I === undefined || (s.amount !== undefined && (f.I === Math.round(s.amount * 10 ** decimals) ||
        (decimals === 0 && f.I === Math.trunc(s.amount))));
    });
  });
}

/** Un artículo unitario puede codificar 2 como "000002" o como "002000". No se usa una heurística una vez verificado. */
export function verifiedUnitDivisor(format: string | null, samples: LabelSample[]): 1 | 1000 | null {
  const t = parseTemplate(format);
  if (!t?.fields.C || !samples.length) return null;
  const valid = ([1, 1000] as const).filter((factor) => samples.every((s) =>
    s.quantity && readFields(s.barcode, t)?.C === s.quantity * factor));
  return valid.length === 1 ? valid[0] : null;
}

/** Retira la elección antes de aplicar: un segundo clic no puede volver a consumirla. */
export function takePilotChoice<T>(pending: { current: { scope: string; choices: T[] } | null }, scope: string, choose: (candidate: T) => boolean): T | null {
  if (pending.current?.scope !== scope) return null;
  const choice = pending.current.choices.find(choose);
  if (!choice) return null;
  pending.current = null;
  return choice;
}
