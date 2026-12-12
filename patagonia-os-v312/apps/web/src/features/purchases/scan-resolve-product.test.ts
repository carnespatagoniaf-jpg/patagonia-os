import assert from "node:assert/strict";
import { test } from "node:test";
import { barcodeMap } from "../products/barcode-scan";
import { stockTakeDiff } from "../inventory/stock-take";
import { resolveProductScan } from "./scan-resolve-product";

const products = [{ id: "leche", code: "1001" }, { id: "yerba", code: "1002", active: false }];
const codes = barcodeMap([{ barcode: "7790080000016", productId: "leche", units: 1 }, { barcode: "17790080000013", productId: "leche", units: 12 }]);

test("escanear en compras e inventario: código interno, EAN, caja del proveedor y N*código", () => {
  assert.deepEqual(resolveProductScan("1001", products, codes), { productId: "leche", quantity: 1 });
  assert.deepEqual(resolveProductScan("7790080000016", products, codes), { productId: "leche", quantity: 1 });
  assert.deepEqual(resolveProductScan("17790080000013", products, codes), { productId: "leche", quantity: 12 });
  assert.deepEqual(resolveProductScan("3*1001", products, codes), { productId: "leche", quantity: 3 });
  assert.equal(resolveProductScan("1002", products, codes), null); // inactivo
  assert.equal(resolveProductScan("999", products, codes), null);
});

test("inventario: diferencia con el sistema y al costo, solo lo contado", () => {
  const rows = stockTakeDiff({ leche: 22, yerba: 12 }, [{ id: "leche", stock: 24, cost: 900 }, { id: "yerba", stock: 12, cost: 3000 }, { id: "azucar", stock: 5, cost: 800 }]);
  assert.deepEqual(rows.map((r) => [r.productId, r.diff, r.value]), [["leche", -2, -1800], ["yerba", 0, 0]]);
});
