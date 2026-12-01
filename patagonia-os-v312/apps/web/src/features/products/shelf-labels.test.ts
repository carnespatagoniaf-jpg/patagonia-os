import assert from "node:assert/strict";
import { test } from "node:test";
import { buildShelfLabelsHtml, shelfNameSize } from "./shelf-labels";

test("una etiqueta por producto, con la promo si tiene y sin inyectar HTML", () => {
  const html = buildShelfLabelsHtml(
    [
      { name: "Gaseosa <cola> 2,25 L", code: "2001", price: 2000, detail: "la unidad", promo: "2x1" },
      { name: "Leche", code: "1001", price: 1500, detail: "la unidad", promo: null }
    ],
    "Súper"
  );
  assert.equal((html.match(/class="cell"/g) ?? []).length, 2);
  assert.equal((html.match(/class="promo"/g) ?? []).length, 1);
  assert.ok(html.includes("Gaseosa &lt;cola&gt; 2,25 L"));
  assert.ok(html.includes("$2.000"));
  assert.equal(shelfNameSize("Leche"), 13);
  assert.ok(shelfNameSize("Galletitas dulces rellenas sabor vainilla 300 g") < 10);
});
