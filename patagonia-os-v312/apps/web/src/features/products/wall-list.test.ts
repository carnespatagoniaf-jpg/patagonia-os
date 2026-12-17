import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_CATEGORY_KEY, buildWallListHtml, groupByCategory, type WallProduct } from "./wall-list";

const p = (id: string, code: string, name: string, categoryId: string | null, priceRetail = 1000): WallProduct => ({ id, code, name, unit: "kg", priceRetail, categoryId });

const categories = [
  { id: "c-vac", name: "Vacuno" },
  { id: "c-cer", name: "Cerdo" },
  { id: "c-vacia", name: "Vacía" }
];

test("agrupa en el orden de las categorías, por código adentro, sin grupos vacíos y Sin categoría al final", () => {
  const groups = groupByCategory(
    [p("1", "10", "Asado", "c-vac"), p("2", "2", "Vacío", "c-vac"), p("3", "5", "Bondiola", "c-cer"), p("4", "7", "Carbón", null), p("5", "8", "Viejo", "borrada")],
    categories
  );
  assert.deepEqual(groups.map((g) => g.label), ["Vacuno", "Cerdo", "Sin categoría"]);
  assert.deepEqual(groups[0].products.map((x) => x.code), ["2", "10"]);
  assert.equal(groups[2].key, NO_CATEGORY_KEY);
  assert.deepEqual(groups[2].products.map((x) => x.name), ["Carbón", "Viejo"]);
});

test("sin categorías cargadas queda un solo grupo", () => {
  const groups = groupByCategory([p("1", "B1", "Uno", null), p("2", "A2", "Dos", undefined as unknown as null)], []);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].products.map((x) => x.code), ["A2", "B1"]);
});

test("la hoja de la pared lleva códigos y nombres, escapados, y precio solo si se pide", () => {
  const groups = groupByCategory([p("1", "12", "Bife <angosto>", "c-vac", 14400)], categories);
  const sin = buildWallListHtml(groups, { business: "Carnes & Co", date: "06/12/2026", withPrices: false });
  assert.match(sin, /<span class="code">12<\/span>/);
  assert.match(sin, /Bife &lt;angosto&gt;/);
  assert.match(sin, /Carnes &amp; Co/);
  assert.match(sin, /1 productos · 06\/12\/2026/);
  assert.doesNotMatch(sin, /\$14\.400/);
  const con = buildWallListHtml(groups, { business: "", date: "06/12/2026", withPrices: true });
  assert.match(con, /\$14\.400<small>\/kg<\/small>/);
});
