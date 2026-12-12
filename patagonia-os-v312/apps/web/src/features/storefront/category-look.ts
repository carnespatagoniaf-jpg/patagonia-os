// Tienda online: el ícono y el color de cada rubro, para el recuadro del producto mientras no tenga foto. Lógica pura.

export type CategoryIcon =
  | "almacen" | "bebidas" | "vinos" | "lacteos" | "carniceria" | "pescaderia" | "verduleria" | "frutas" | "panaderia"
  | "fiambreria" | "congelados" | "limpieza" | "perfumeria" | "bebes" | "mascotas" | "kiosco" | "galletitas" | "huevos" | "bazar" | "otros";

const RULES: Array<[RegExp, CategoryIcon]> = [
  [/vino|cerveza|licor|bodega|espumante/, "vinos"],
  [/bebida|gaseosa|agua|jugo|soda/, "bebidas"],
  [/lacteo|leche|yogur|queso(?! de maquina)/, "lacteos"],
  [/carne|carnic|pollo|cerdo|asado/, "carniceria"],
  [/pesca|pescado|mariscos/, "pescaderia"],
  [/fruta/, "frutas"],
  [/verdu|hortaliza/, "verduleria"],
  [/pan(aderia)?\b|panificad|facturas|budin/, "panaderia"],
  [/fiambre|embutido|salame|jamon/, "fiambreria"],
  [/congelad|helado|frozen/, "congelados"],
  [/limpieza|detergente|lavandina/, "limpieza"],
  [/perfum|higiene|cuidado personal|tocador/, "perfumeria"],
  [/beb[eé]s?\b|panal/, "bebes"],
  [/mascota|perro|gato/, "mascotas"],
  [/kiosco|golosina|caramelo|chocolate|snack/, "kiosco"],
  [/galletit|cereal|desayuno/, "galletitas"],
  [/huevo/, "huevos"],
  [/bazar|descartable|hogar|ferreteria/, "bazar"],
  [/almacen|despensa|secos|almacén/, "almacen"]
];

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function categoryIcon(categoryName: string | null | undefined): CategoryIcon {
  const n = plain(categoryName ?? "");
  for (const [re, icon] of RULES) if (re.test(n)) return icon;
  return "otros";
}

/** Fondo suave para el recuadro del producto (siempre el mismo para el mismo rubro). */
export const ICON_TINT: Record<CategoryIcon, string> = {
  almacen: "#fdf3e2", bebidas: "#e6f2fb", vinos: "#f6e9ef", lacteos: "#eef4fb", carniceria: "#fbeaea", pescaderia: "#e5f3f5",
  verduleria: "#e9f6e6", frutas: "#fdeee7", panaderia: "#f8efe3", fiambreria: "#fbeee9", congelados: "#e9f3fb", limpieza: "#e8f4f3",
  perfumeria: "#f3eefb", bebes: "#fdf0f5", mascotas: "#f3f0ea", kiosco: "#fbeef6", galletitas: "#f9f2e4", huevos: "#fbf6e6",
  bazar: "#eef0f3", otros: "#f1f3f6"
};

/** Iniciales para el recuadro: "Yerba mate Don Anselmo" → "YM". */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w.length > 1 || /\d/.test(w));
  const out = words.length >= 2 ? words.slice(0, 2).map((w) => w[0]).join("") : (words[0] ?? name).slice(0, 2);
  return out.toUpperCase();
}

/** Para la pantalla "Todo": los primeros N de cada rubro (rápido aunque haya miles de productos). */
export function groupForHome<T extends { categoryId: string | null }>(products: T[], categories: Array<{ id: string; name: string }>, perCategory: number) {
  const by = new Map<string, T[]>();
  for (const p of products) {
    const k = p.categoryId ?? "";
    const list = by.get(k) ?? [];
    list.push(p);
    by.set(k, list);
  }
  const ordered = categories.filter((c) => by.has(c.id)).map((c) => ({ id: c.id, name: c.name, items: by.get(c.id)! }));
  if (by.has("")) ordered.push({ id: "", name: "Otros", items: by.get("")! });
  return ordered.map((g) => ({ ...g, total: g.items.length, items: g.items.slice(0, perCategory) }));
}
