import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Product } from "@patagonia/domain";
import { addScannedItem, emptyPaper } from "./paper";
import { decodeScaleCode, type ScaleCatalogItem, type ScaleSaleProfile } from "./profile";

// REAL carnemania (18/12/2026, 19:04): Systel Cuora Max leída el 17/12, "20PPPPIIIIII" importe en pesos sin decimales.
// El 44 "pata y muslo" se cargó en la balanza después de leerla y la caja frenaba la venta. En la balanza el número
// de cada producto es su código en Patagonia (124 de 124): la caja lo toma por el código, sin volver a leer.
const withCheck = (first12: string) => {
  const sum = first12.split("").map(Number).reduce((acc, x, i) => acc + x * (i % 2 === 0 ? 1 : 3), 0);
  return first12 + ((10 - (sum % 10)) % 10);
};
const item = (code: number, name: string, price: number): ScaleCatalogItem => ({ code, name, saleType: "P", prices: [price, 0], eanType: 0, eanConfig: null });
const profile: ScaleSaleProfile = {
  scaleKey: "systel-8b2586fe",
  brand: "systel",
  weighedFormat: "20PPPPIIIIII",
  unitFormat: "21PPPPIIIIII",
  totalFormat: "22AAIIIIIIII",
  amountDecimals: 0,
  genericCodes: [],
  catalog: [item(43, "pata y muslo x3", 12000), item(45, "alita x KG", 2800)]
};
const product = (id: string, code: string, name: string, price: number, unit: "kg" | "unit" = "kg", active = true) =>
  ({ id, code, name, unit, priceRetail: price, active }) as unknown as Product;
const products = [product("p43", "43", "pata y muslo x3", 12000), product("p44", "44", "pata y muslo", 4800), product("p45", "45", "alita x KG", 2800)];

describe("[REAL] carnemania: producto cargado en la balanza después de leerla", () => {
  it("el 44 (1,135 kg × $4.800 = $5.448) entra solo, por el código del producto", () => {
    const d = decodeScaleCode(withCheck("200044005448"), profile);
    const r = addScannedItem(emptyPaper(), d, [], products);
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.item.productId, "p44");
      assert.equal(r.item.quantity, 1.135);
      assert.equal(r.item.amount, 5448);
    }
  });

  it("código de Patagonia con ceros adelante (\"0044\") también", () => {
    const r = addScannedItem(emptyPaper(), decodeScaleCode(withCheck("200044005448"), profile), [], [product("p44", "0044", "pata y muslo", 4800)]);
    assert.equal(r.ok, true);
  });

  it("si no hay producto con ese código, sigue diciendo qué hacer y no agrega nada", () => {
    const r = addScannedItem(emptyPaper(), decodeScaleCode(withCheck("200099005448"), profile), [], products);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.reason, /N\.º 99.*Mi balanza/);
  });

  it("dos productos activos con el mismo código: no adivina", () => {
    const r = addScannedItem(emptyPaper(), decodeScaleCode(withCheck("200044005448"), profile), [], [...products, product("otro", "44", "otro", 4800)]);
    assert.equal(r.ok, false);
  });

  it("un producto inactivo con ese código no cuenta", () => {
    const r = addScannedItem(emptyPaper(), decodeScaleCode(withCheck("200044005448"), profile), [], [product("p44", "44", "pata y muslo", 4800, "kg", false)]);
    assert.equal(r.ok, false);
  });

  it("los productos leídos siguen igual (45 alita, $2.800 = 1 kg)", () => {
    const r = addScannedItem(emptyPaper(), decodeScaleCode(withCheck("200045002800"), profile), [{ code: 45, kind: "product", productId: "p45" }], products);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.item.quantity, 1);
  });
});
