import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Product } from "@patagonia/domain";
import { calibrateFromPaperAmount, factoryLabelQuestion } from "./factory-label-check";
import { DEFAULT_SCALE_CONFIG } from "./scale-barcode";
import { resolveScan } from "./scan-resolve";

// REAL cliente 157 (CARNEMANIA, video del 19/12/2026): ticket "[ 2] - VACIO 1,135 kg × 19000 $/kg = 21565 $",
// TOTAL $21.565. Códigos leídos del video: etiqueta del producto y TOTAL de la balanza.
const LABEL = "2000020215659";
const TOTAL = "2201000215656";
const vacio = { id: "vacio", code: "2", name: "VACIO", unit: "kg", priceRetail: 19000, active: true } as unknown as Product;
const products = [vacio];

describe("etiqueta con importe en una sucursal sin calibrar (cliente 157)", () => {
  it("con el formato de fábrica se lee mal: 2,156 kg (el error que se vio en el local)", () => {
    const r = resolveScan(LABEL, products, DEFAULT_SCALE_CONFIG);
    assert.equal(r.type, "label");
    if (r.type === "label") assert.equal(r.quantity, 2.156);
  });

  it("con el importe del papel detecta el formato y lee VACIO 1,135 kg = $21.565", () => {
    const config = calibrateFromPaperAmount(LABEL, 21565, products);
    assert.ok(config);
    assert.equal(config.payloadType, "amount");
    const r = resolveScan(LABEL, products, config);
    assert.equal(r.type, "label");
    if (r.type === "label") {
      assert.equal(r.product.name, "VACIO");
      assert.equal(r.quantity, 1.135);
      assert.equal(r.amount, 21565);
    }
    // Y con ese formato el TOTAL del ticket se reconoce como TOTAL, no como un producto.
    const t = resolveScan(TOTAL, products, config);
    assert.equal(t.type, "systel_total");
    if (t.type === "systel_total") assert.equal(t.amount, 21565);
  });

  it("no acepta un importe que no es el de la etiqueta (el TOTAL de otro ticket, un error de tipeo)", () => {
    assert.equal(calibrateFromPaperAmount(LABEL, 40965, products), null);
    assert.equal(calibrateFromPaperAmount(LABEL, 0, products), null);
  });

  it("no acepta un formato que lleva a un producto que no existe en Patagonia", () => {
    assert.equal(calibrateFromPaperAmount(LABEL, 21565, []), null);
  });

  it("la pregunta muestra lo que se va a cobrar", () => {
    const q = factoryLabelQuestion("VACIO", 2.156, "kg", 40964);
    assert.match(q, /VACIO, 2,156 kg = \$40\.964/);
    assert.match(q, /¿Coincide con lo que dice el papel/);
  });
});
