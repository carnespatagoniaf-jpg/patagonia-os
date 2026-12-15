import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_COMPRA, NO_ECONOMICS, recPrefillFromSalida, tropaEconomics, type FrigoByproduct, type FrigoDt, type FrigoMedia, type FrigoSalida } from "./frigo-logic";

const dt = (p: Partial<FrigoDt> = {}): FrigoDt => ({
  id: "d1", branchId: "b1", dtNumber: "DT-1", dtDate: "2026-11-20", producer: "Productor", renspa: null, origin: null, category: "Novillo",
  heads: 2, tropa: 101, slaughterDate: "2026-11-21", status: "faenado", notes: null, ...NO_ECONOMICS, ...NO_COMPRA, ...p
});
const media = (id: string, kg: number, salidaId: string | null = null, tropa = 101): FrigoMedia => ({
  id, dtId: "d1", tropa, garron: Number(id.slice(1)), slaughterDate: "2026-11-21", animal: 1, side: 1, kg, camaraId: "c1", salidaId, extGarron: null
});
const salida = (id: string, p: Partial<FrigoSalida> = {}): FrigoSalida => ({
  id, number: 7, salidaDate: "2026-11-22", kind: "cliente", customerId: "cli", customerName: "Carnicería B", destBranchName: null, productName: null,
  pricePerKg: 5000, totalKg: 0, total: 0, notes: null, voidedAt: null, voidedReason: null, ...p
});
const byproduct = (amount: number, voidedAt: string | null = null): FrigoByproduct => ({
  id: `b${amount}`, dtId: "d1", kind: "cuero", description: null, quantity: 2, unit: "u", amount, customerId: null, customerName: null,
  saleDate: "2026-11-22", notes: null, voidedAt
});

// 4 medias, 480 kg al gancho.
const medias = [media("m1", 120, "s1"), media("m2", 121, "s1"), media("m3", 118, "s2"), media("m4", 121)];

test("rendimiento, costo por kilo y ganancia de una tropa propia pagada por kilo vivo", () => {
  const e = tropaEconomics(
    dt({ liveKg: 900, priceBasis: "vivo", price: 2000, commissionPct: 3, freight: 50000, otherCosts: 10000 }),
    medias,
    [salida("s1"), salida("s2", { kind: "sucursal", pricePerKg: null })],
    [byproduct(40000), byproduct(9999, "2026-11-23")]
  );
  assert.equal(e.ganchoKg, 480);
  assert.equal(Math.round(e.yieldRatio! * 1000), 533); // 480 / 900
  assert.equal(e.haciendaCost, 1_800_000);
  assert.equal(e.commission, 54_000);
  assert.equal(e.totalCost, 1_914_000);
  assert.equal(e.costPerKg, 1_914_000 / 480);
  assert.equal(e.soldKg, 241);
  assert.equal(e.soldRevenue, 1_205_000);
  assert.equal(e.ownBranchKg, 118);
  assert.equal(e.stockKg, 121);
  assert.equal(e.byproductsIncome, 40000); // el anulado no cuenta
  // 1.205.000 + 40.000 − 241 kg × 3.987,5
  assert.equal(e.result, Math.round(1_205_000 + 40_000 - 241 * (1_914_000 / 480)));
});

test("por kilo al gancho y por cabeza", () => {
  assert.equal(tropaEconomics(dt({ priceBasis: "gancho", price: 4000 }), medias, [], []).haciendaCost, 1_920_000);
  assert.equal(tropaEconomics(dt({ priceBasis: "cabeza", price: 900000 }), medias, [], []).haciendaCost, 1_800_000);
});

test("sin precio no hay costo ni ganancia, pero sí rendimiento", () => {
  const e = tropaEconomics(dt({ liveKg: 800 }), medias, [salida("s1")], []);
  assert.equal(e.totalCost, null);
  assert.equal(e.result, null);
  assert.equal(e.yieldRatio, 0.6);
});

test("una salida anulada vuelve a cámara", () => {
  const e = tropaEconomics(dt({ priceBasis: "cabeza", price: 900000 }), medias, [salida("s1", { voidedAt: "2026-11-23" }), salida("s2", { kind: "sucursal", pricePerKg: null })], []);
  assert.equal(e.soldKg, 0);
  assert.equal(e.stockKg, 480 - 118);
});

test("faena a terceros: gana el servicio y los subproductos, sin costo de compra", () => {
  const porCabeza = tropaEconomics(dt({ ownerCustomerId: "dueño", serviceBasis: "cabeza", servicePrice: 45000 }), medias, [], [byproduct(30000)]);
  assert.equal(porCabeza.serviceIncome, 90000);
  assert.equal(porCabeza.totalCost, null);
  assert.equal(porCabeza.result, 120000);
  assert.equal(porCabeza.serviceCharged, false);
  const porKilo = tropaEconomics(dt({ ownerCustomerId: "dueño", serviceBasis: "kg", servicePrice: 150, serviceChargeId: "ch" }), medias, [], []);
  assert.equal(porKilo.serviceIncome, 72000);
  assert.equal(porKilo.serviceCharged, true);
});

test("el REC de una salida: un renglón por tropa con kilos y medias", () => {
  const ms = [media("m1", 120.5, "s1", 101), media("m2", 121, "s1", 101), media("m3", 99, "s1", 102), media("m4", 100, "otra", 102)];
  const p = recPrefillFromSalida(salida("s1"), ms);
  assert.deepEqual(p, {
    customerId: "cli",
    receptorName: "Carnicería B",
    notes: "Frigorífico · remito 0001-00000007",
    items: [
      { productName: "Media res", tropa: "101", kilos: "241,5", unidades: "2" },
      { productName: "Media res", tropa: "102", kilos: "99", unidades: "1" }
    ]
  });
  assert.equal(recPrefillFromSalida(salida("s1", { kind: "sucursal" }), ms), null);
  assert.equal(recPrefillFromSalida(salida("s1", { voidedAt: "2026-11-23" }), ms), null);
});
