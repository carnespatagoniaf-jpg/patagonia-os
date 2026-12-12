import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildProductRows, mapColumns } from "./import-parse";
import { buildPriceListTable, nameKey, parseReadPriceList } from "./price-list-photo";

describe("parseReadPriceList", () => {
  it("descarta renglones sin nombre o sin precio y limpia el texto", () => {
    const list = parseReadPriceList({
      items: [
        { code: " 12 ", name: "  Asado   de tira ", price: 12500, unit: "kg", category: "Vacuno" },
        { code: "", name: "", price: 100, unit: "kg", category: "" },
        { code: "", name: "Vacío", price: 0, unit: "kg", category: "" },
        { code: "", name: "Huevos", price: "3000", unit: "unit", category: "" },
        { code: "", name: "Leche 1 L", price: 1599.999, unit: "unit", category: "Lácteos" }
      ],
      warnings: ["No se lee bien el precio de Vacío", 3]
    });
    assert.deepEqual(list.items, [
      { code: "12", name: "Asado de tira", price: 12500, unit: "kg", category: "Vacuno" },
      { code: "", name: "Leche 1 L", price: 1600, unit: "unit", category: "Lácteos" }
    ]);
    assert.deepEqual(list.warnings, ["No se lee bien el precio de Vacío"]);
  });

  it("no se rompe con cualquier cosa", () => {
    assert.deepEqual(parseReadPriceList(null), { items: [], warnings: [] });
    assert.deepEqual(parseReadPriceList({ items: "x" }), { items: [], warnings: [] });
  });
});

describe("buildPriceListTable", () => {
  const item = (name: string, price: number, extra: Partial<{ code: string; unit: "kg" | "unit"; category: string }> = {}) => ({
    code: "",
    unit: "kg" as const,
    category: "",
    ...extra,
    name,
    price
  });

  it("negocio vacío: numera desde 1", () => {
    const { table } = buildPriceListTable([item("Asado", 12000), item("Huevos", 3000, { unit: "unit", category: "Almacén" })], []);
    assert.deepEqual(table, [
      ["Código", "Nombre", "Unidad", "Precio de venta", "Categoría"],
      ["1", "Asado", "kg", 12000, ""],
      ["2", "Huevos", "unidad", 3000, "Almacén"]
    ]);
  });

  it("un producto ya cargado con el mismo nombre conserva su código (se actualiza, no se duplica)", () => {
    const r = buildPriceListTable([item("matambre de cerdo", 9000), item("Pollo", 4000)], [
      { code: "MAT", name: "Matambre de Cerdo." },
      { code: "7", name: "Bife" }
    ]);
    assert.equal(r.matchedExisting, 1);
    assert.deepEqual(r.table.slice(1).map((row) => row[0]), ["MAT", "8"]);
  });

  it("usa el código de la lista si está libre; si choca con otro producto, le da uno nuevo", () => {
    const r = buildPriceListTable([item("Vacío", 13000, { code: "20" }), item("Entraña", 15000, { code: "7" })], [{ code: "7", name: "Bife" }]);
    assert.deepEqual(r.table.slice(1).map((row) => row[0]), ["20", "21"]);
  });

  it("dos fotos con el mismo producto: queda el primero", () => {
    const r = buildPriceListTable([item("Asado", 12000), item("ASADO", 12500)], []);
    assert.equal(r.duplicates, 1);
    assert.equal(r.table.length, 2);
  });

  it("la tabla pasa por la vista previa de Importar igual que un Excel", () => {
    const { table } = buildPriceListTable([item("Asado", 12000), item("Huevos", 3000, { unit: "unit" })], []);
    const mapping = mapColumns("products", table[0]);
    assert.deepEqual(mapping.missingRequired, []);
    const rows = buildProductRows(table, mapping, new Set(), false);
    assert.deepEqual(rows.map((r) => r.status), ["new", "new"]);
    assert.equal(rows[0].payload?.price_retail, 12000);
    assert.equal(rows[1].payload?.unit, "unit");
  });

  it("nameKey ignora acentos, mayúsculas y signos", () => {
    assert.equal(nameKey("  Vacío  (x KG). "), "vacio x kg");
  });
});
