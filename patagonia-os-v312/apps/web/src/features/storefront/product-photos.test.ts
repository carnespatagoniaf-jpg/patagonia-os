import { test } from "node:test";
import assert from "node:assert/strict";
import { barcodesToSearch, fitSize, isSearchableBarcode, offImage } from "./product-photos";

test("qué códigos sirven para buscar la foto", () => {
  assert.equal(isSearchableBarcode("7790070012345"), true);
  assert.equal(isSearchableBarcode("12345678"), true);
  assert.equal(isSearchableBarcode("17790070012342"), true);
  assert.equal(isSearchableBarcode("2001234012345"), false); // etiqueta de balanza
  assert.equal(isSearchableBarcode("1234"), false);
});

test("un código por producto sin foto, el de la unidad antes que el de la caja", () => {
  const r = barcodesToSearch(
    [
      { productId: "a", barcode: "17790070012342", units: 12 },
      { productId: "a", barcode: "7790070012345", units: 1 },
      { productId: "b", barcode: "7790000000001", units: 1 },
      { productId: "c", barcode: "2001234012345", units: 1 }
    ],
    new Set(["b"])
  );
  assert.deepEqual(r, [{ productId: "a", barcode: "7790070012345" }]);
});

test("leer la foto de la respuesta de Open Food Facts", () => {
  assert.equal(offImage({ status: 1, product: { image_front_url: "https://images.openfoodfacts.org/a.jpg" } }), "https://images.openfoodfacts.org/a.jpg");
  assert.equal(offImage({ status: 1, product: { image_url: "https://images.openfoodfacts.org/b.jpg" } }), "https://images.openfoodfacts.org/b.jpg");
  assert.equal(offImage({ status: 0 }), null);
  assert.equal(offImage({ status: 1, product: { image_front_url: "http://inseguro.jpg" } }), null);
  assert.equal(offImage(null), null);
});

test("achicar la foto", () => {
  assert.deepEqual(fitSize(1200, 900), { width: 600, height: 450 });
  assert.deepEqual(fitSize(400, 300), { width: 400, height: 300 });
});
