import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Product } from "@patagonia/domain";
import { buildPriceListPdf } from "./price-list-pdf";
import { priceListFileName, priceListSections } from "./whatsapp-logic";

function product(p: Partial<Product> & Pick<Product, "id" | "name">): Product {
  return { code: p.id, unit: "kg", cost: 1000, priceRetail: 10000, stock: 5, minStock: 0, active: true, ...p } as Product;
}

const categories = [
  { id: "vaca", name: "Vaca", sortOrder: 1 },
  { id: "pollo", name: "Pollo", sortOrder: 2 }
];

describe("secciones de la lista de precios", () => {
  it("una por categoría, en orden, con precio y unidad", () => {
    const sections = priceListSections(
      [
        product({ id: "1", name: "Vacío", priceRetail: 14900, categoryId: "vaca" }),
        product({ id: "2", name: "Pollo entero", priceRetail: 4300, categoryId: "pollo" }),
        product({ id: "3", name: "Huevos x6", unit: "unit", priceRetail: 1800 })
      ],
      categories,
      { categoryIds: null, listId: null }
    );
    assert.deepEqual(sections.map((s) => s.title), ["Vaca", "Pollo", "Otros"]);
    assert.equal(sections[2].items[0].unitText, "c/u");
    assert.equal(sections[0].items[0].price, 14900);
  });

  it("una sola categoría sin nombre no lleva título", () => {
    const sections = priceListSections([product({ id: "1", name: "Vacío" })], [], { categoryIds: null, listId: null });
    assert.equal(sections.length, 1);
    assert.equal(sections[0].title, null);
  });

  it("nombre del archivo", () => {
    assert.equal(priceListFileName("Carnes Patagonia", "30/11/2026"), "Lista de precios - Carnes Patagonia - 30-11-2026.pdf");
    assert.equal(priceListFileName("A/B: C", "hoy"), "Lista de precios - A B C - hoy.pdf");
    assert.equal(priceListFileName(" ", "30/11/2026"), "Lista de precios - 30-11-2026.pdf");
  });
});

describe("PDF de la lista de precios", () => {
  it("arma un PDF de varias páginas con 120 productos", async () => {
    const products = Array.from({ length: 120 }, (_, i) =>
      product({ id: String(i), name: `Producto ${i} con nombre largo de carnicería`, priceRetail: 1000 + i * 37, categoryId: i % 2 ? "vaca" : "pollo" })
    );
    const blob = await buildPriceListPdf({
      businessName: "Carnes Patagonia",
      dateLabel: "30/11/2026",
      branchName: "Haedo",
      sections: priceListSections(products, categories, { categoryIds: null, listId: null })
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const text = new TextDecoder("latin1").decode(bytes);
    assert.ok(text.startsWith("%PDF-"));
    const pages = (text.match(/\/Type \/Page\b/g) ?? []).length;
    assert.ok(pages >= 3, `páginas: ${pages}`);
    assert.ok(bytes.byteLength < 1_000_000, `pesa ${bytes.byteLength}`);
  });
});
