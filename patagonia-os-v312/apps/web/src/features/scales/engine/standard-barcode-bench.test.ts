import assert from "node:assert/strict";
import test from "node:test";
import type { Product } from "@patagonia/domain";
import { BENCH_FORMAT, benchFormatForCheckout, benchPermitted, createBenchScale, setBenchEnabled } from "./standard-barcode-bench";
import { buildKretzWeight255, buildSystelWeighedFormat, readKretzFormat, readSystelWeighedFormat } from "./standard-native-format";
import { decodeStandardItem } from "../sale/standard-item-barcode";
import { resolveStandardCheckout } from "../sale/standard-checkout";
import { withCheckDigit } from "../sale/label-template";

const product: Product = { id: "50", code: "50", name: "Asado", unit: "kg", cost: 8000, priceRetail: 12000, stock: 10, minStock: 0 };
const code = withCheckDigit("290005000215");

test("la Report de referencia tiene 5 cifras de PLU y 5 de gramos", () => {
  const known = readKretzFormat("2112001", true)!;
  assert.deepEqual(decodeStandardItem("2100037017403", known.format, 31000), { plu: 37, grams: 1740 });
  assert.equal(known.payload, "grams");
});

test("las instrucciones nativas son distintas, pero el contrato es el mismo", () => {
  assert.equal(buildKretzWeight255("2002101", BENCH_FORMAT), "2912101");
  assert.equal(buildKretzWeight255("2002105", BENCH_FORMAT), null); // El 1070 modificaría también la distribución de unitarios.
  assert.equal(buildKretzWeight255("2002901", BENCH_FORMAT), null); // Prefijo unitario en conflicto.
  assert.equal(buildSystelWeighedFormat(BENCH_FORMAT), "29PPPPPCCCCC");
  assert.equal(readSystelWeighedFormat("29PPPPPIIIII", true)?.payload, "other");
  assert.equal(readSystelWeighedFormat("29PPPPPCCCCC", false)?.printsItemBarcode, false);
});

test("dos equipos simulados imprimen el mismo código y reconectar no reescribe", async () => {
  const scales = [createBenchScale("Kretz"), createBenchScale("Systel")] as const;
  for (const scale of scales) {
    assert.equal((await scale.connect(["50", "12345"])).status, "configured");
    assert.equal(scale.print(50, 215), code);
    assert.equal(scale.print(50, 31001), null);
    assert.equal((await scale.connect(["50", "12345"])).status, "already_configured");
    assert.equal(scale.writes(), 1);
  }
});

test("el checkout estricto carga 215 gramos con el precio de la ficha", () => {
  const result = resolveStandardCheckout(code, [product], BENCH_FORMAT);
  assert.equal(result?.type, "label");
  if (result?.type !== "label") return;
  assert.equal(result.quantity, 0.215);
  assert.equal(result.quantity * result.product.priceRetail, 2580);
});

test("los códigos viejos y los TOTAL no son del formato único: siguen el camino de siempre", () => {
  for (const raw of ["2100100002152", "2220000007801", "0000014550003", "000014550003", "000123456786", "7790001000014"]) {
    assert.equal(resolveStandardCheckout(raw, [product], BENCH_FORMAT), null, raw);
  }
});

test("el checkout estricto no adivina PLU ni peso con el prefijo propio", () => {
  const invalid = [
    [code.slice(0, -1) + ((Number(code.at(-1)) + 1) % 10), [product]],
    [withCheckDigit("290005000000"), [product]], // Cero.
    [withCheckDigit("290005031001"), [product]], // Mayor a 31 kg.
    [withCheckDigit("290005100215"), [product]], // PLU desconocido.
    [code, [product, { ...product, id: "otro", code: "0050" }]],
    [code, [{ ...product, active: false }]],
    [code, [{ ...product, priceRetail: 0 }]],
    [code, [{ ...product, unit: "unit" }]],
    [code, [product, { ...product, id: "otra", code }]], // Colisión con EAN comercial.
  ] as const;
  for (const [raw, products] of invalid) assert.equal(resolveStandardCheckout(raw, products, BENCH_FORMAT)?.type, "error", raw);
  assert.equal(resolveStandardCheckout(code, [product], null), null);
  assert.equal(resolveStandardCheckout("50", [product], BENCH_FORMAT), null);
});

test("ensayo solo en demo sin BD y en la misma pestaña y sucursal", () => {
  assert.equal(benchPermitted(true, "demo", "1", false), true);
  assert.equal(benchPermitted(false, "demo", "1", false), false);
  assert.equal(benchPermitted(true, "production", "1", false), false);
  assert.equal(benchPermitted(true, "demo", "0", false), false);
  assert.equal(benchPermitted(true, "demo", "1", true), false);
  const s = new Map<string, string>();
  const storage = { getItem: (k: string) => s.get(k) ?? null, setItem: (k: string, v: string) => { s.set(k, v); }, removeItem: (k: string) => { s.delete(k); } };
  assert.equal(benchFormatForCheckout(true, "a", storage), null);
  setBenchEnabled("a", true, storage);
  assert.equal(benchFormatForCheckout(true, "a", storage), BENCH_FORMAT);
  assert.equal(benchFormatForCheckout(true, "b", storage), null);
  assert.equal(benchFormatForCheckout(false, "a", storage), null);
  setBenchEnabled("a", false, storage);
  assert.equal(benchFormatForCheckout(true, "a", storage), null);
});