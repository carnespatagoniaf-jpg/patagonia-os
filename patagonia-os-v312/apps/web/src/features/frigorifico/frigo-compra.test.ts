import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_COMPRA, NO_ECONOMICS, compraRows, compraTotals, haciendaCost, isCompra, recPrefillFromSalida, resizeCompraRows, tropaLabel, type FrigoDt, type FrigoMedia, type FrigoSalida } from "./frigo-logic";

// Compra en el gancho (migración 295).

test("30 medias son 30 filas con la tropa y la cámara de arriba", () => {
  const rows = compraRows(30, "812", "c1");
  assert.equal(rows.length, 30);
  assert.deepEqual(rows[0], { kg: "", tropa: "812", garron: "", camaraId: "c1" });
});

test("cambiar la cantidad no borra lo ya pesado", () => {
  const rows = compraRows(3, "", "c1").map((r, i) => ({ ...r, kg: String(100 + i) }));
  const more = resizeCompraRows(rows, 5, "", "c2");
  assert.equal(more.length, 5);
  assert.deepEqual(more.slice(0, 3).map((r) => r.kg), ["100", "101", "102"]);
  assert.equal(more[4].camaraId, "c2");
  assert.deepEqual(resizeCompraRows(more, 2, "", "c1").map((r) => r.kg), ["100", "101"]);
  assert.equal(resizeCompraRows(more, -1, "", "c1").length, 0);
});

test("totales: kilos de cada media, precio por kilo y los impuestos aparte", () => {
  const t = compraTotals([106.4, 98, 101.6, 0], 5000, 21000);
  assert.equal(t.totalKg, 306);
  assert.equal(t.lines, 1_530_000);
  assert.equal(t.total, 1_551_000);
  assert.equal(t.average, 102);
});

test("tropa desconocida se muestra como raya", () => {
  assert.equal(tropaLabel(0), "—");
  assert.equal(tropaLabel(812), "812");
});

const compra: FrigoDt = {
  id: "d9", branchId: "b1", dtNumber: "0001-00000123", dtDate: "2026-12-14", producer: "Frigorífico del Sur", renspa: null, origin: null,
  category: "Novillo", heads: 2, tropa: null, slaughterDate: "2026-12-14", status: "faenado", notes: null,
  ...NO_ECONOMICS, priceBasis: "gancho", price: 5000, ...NO_COMPRA, originKind: "compra", supplierId: "s1", purchaseId: "p1"
};

test("una compra se reconoce y cuesta kilos al gancho por precio", () => {
  assert.equal(isCompra(compra), true);
  assert.equal(isCompra({ ...compra, ...NO_COMPRA }), false);
  assert.equal(haciendaCost(compra, 306), 1_530_000);
});

test("el REC de medias compradas sin tropa va con la tropa vacía", () => {
  const m = (id: string, kg: number, tropa: number): FrigoMedia => ({
    id, dtId: "d9", tropa, garron: Number(id.slice(1)), slaughterDate: "2026-12-14", animal: 1, side: 1, kg, camaraId: "c1", salidaId: "s1", extGarron: null
  });
  const salida: FrigoSalida = {
    id: "s1", number: 7, salidaDate: "2026-12-14", kind: "cliente", customerId: "k1", customerName: "Carnicería Centro", destBranchName: null,
    productName: null, pricePerKg: 6500, totalKg: 204.4, total: 0, notes: null, voidedAt: null, voidedReason: null
  };
  const rec = recPrefillFromSalida(salida, [m("m1", 106.4, 0), m("m2", 98, 812)]);
  assert.deepEqual(rec?.items.map((i) => [i.tropa, i.kilos, i.unidades]), [["", "106,4", "1"], ["812", "98", "1"]]);
});
