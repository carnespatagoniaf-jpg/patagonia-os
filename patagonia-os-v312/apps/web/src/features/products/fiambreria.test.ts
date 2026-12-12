import assert from "node:assert/strict";
import { test } from "node:test";
import { TEMPLATES } from "../import/import-parse";
import { FIAMBRERIA_PRODUCTS_TEMPLATE, priceForGrams, pricePer100g } from "./fiambreria";

test("precio por 100 g y por gramos, en pesos enteros", () => {
  assert.equal(pricePer100g(22000), 2200);
  assert.equal(pricePer100g(13995), 1400);
  assert.equal(priceForGrams(24000, 200), 4800);
  assert.equal(priceForGrams(19500, 150), 2925);
});

test("la plantilla de fiambrería tiene las mismas columnas que la de siempre", () => {
  const cols = TEMPLATES.products.headers.length;
  for (const row of FIAMBRERIA_PRODUCTS_TEMPLATE) assert.equal(row.length, cols, String(row[1]));
  assert.equal(new Set(FIAMBRERIA_PRODUCTS_TEMPLATE.map((r) => r[0])).size, FIAMBRERIA_PRODUCTS_TEMPLATE.length);
});
