import { carcassNorm, carcassTypeKey } from "./carcass-types";

/** Revisión de los cortes de siempre de un animal (287): si pasan del 100 % no se puede repartir nada. */
export interface TemplateCheck {
  /** Suma en % de la res. */
  sum: number;
  over: boolean;
  /** Ids de cortes que tienen el mismo nombre que otro (ej. "Cuadrada" y "cuadrada"). */
  repeated: Set<string>;
  /** Ids de cortes que siguen con el % de fábrica: nadie los revisó. */
  untouched: Set<string>;
}

interface TemplateLike { id: string; cutName: string; yieldPercent: number }
interface DefaultLike { typeKey: string; cutName: string; yieldPercent: number }

export function checkTemplates(templates: TemplateLike[], defaults: DefaultLike[], animalType: string): TemplateCheck {
  const sum = Math.round(templates.reduce((s, t) => s + t.yieldPercent, 0) * 100) / 100;
  const byName = new Map<string, string[]>();
  for (const t of templates) {
    const key = carcassNorm(t.cutName);
    byName.set(key, [...(byName.get(key) ?? []), t.id]);
  }
  const repeated = new Set<string>();
  for (const ids of byName.values()) if (ids.length > 1) ids.forEach((id) => repeated.add(id));

  const typeKey = carcassTypeKey(animalType);
  const factory = new Map(defaults.filter((d) => d.typeKey === typeKey).map((d) => [carcassNorm(d.cutName), d.yieldPercent]));
  const untouched = new Set(
    templates.filter((t) => factory.get(carcassNorm(t.cutName)) === t.yieldPercent).map((t) => t.id)
  );
  return { sum, over: sum > 100, repeated, untouched };
}

/** Qué decirle cuando no se pudo repartir porque los cortes de siempre pasan del 100 %. */
export function overMessage(pct: number, repeated: string[]): string {
  const pctText = String(Math.round(pct * 10) / 10).replace(".", ",");
  const dup = repeated.length > 0 ? ` Repetidos: ${repeated.join(", ")}.` : "";
  return `No se repartió: tus cortes de siempre suman ${pctText} % de la res y no pueden pasar del 100 %.${dup} Abrí "Cortes de siempre" y sacá los que sobran.`;
}
