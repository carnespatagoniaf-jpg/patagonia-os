import assert from "node:assert/strict";
import { test } from "node:test";
import { countResult, summarizeControl, type CutFlowRow } from "./carcass-control";

const base = { unit: "kg", price: 20000, otherIn: 0, otherOut: 0, wasted: 0, extra: 0, lastCount: null };
const rows: CutFlowRow[] = [
  { ...base, productId: "v", name: "Vacío", cost: 12000, stock: 3, carcass: 60, sold: 52, missing: 5, extra: 1, lastCount: "2026-12-05" },
  { ...base, productId: "n", name: "Nalga", cost: 14000, stock: 4, carcass: 40, sold: 35, missing: 1 },
  { ...base, productId: "f", name: "Falda", cost: 8000, stock: -6, carcass: 20, sold: 26, missing: 0 }
];

test("faltante neto, por plata, y los cortes donde más falta", () => {
  const s = summarizeControl(rows);
  assert.equal(s.entered, 120);
  assert.equal(s.sold, 113);
  // Vacío 5 − 1 = 4, nalga 1: faltan 5 kg = 4,2 % de lo que entró → alto.
  assert.equal(s.net, 5);
  assert.equal(s.netPct, 4.2);
  assert.equal(s.verdict, "alto");
  assert.equal(s.netValue, 4 * 12000 + 14000);
  assert.deepEqual(s.worst.map((r) => r.name), ["Vacío", "Nalga"]);
  // La falda da negativo: se vende más de lo que entra.
  assert.deepEqual(s.negatives.map((r) => r.name), ["Falda"]);
});

test("sin conteos no hay veredicto; hasta 2 % es lo que se seca", () => {
  assert.equal(summarizeControl(rows.map((r) => ({ ...r, missing: 0, extra: 0 }))).verdict, "sin-contar");
  const s = summarizeControl([{ ...rows[1], carcass: 100, missing: 2 }]);
  assert.equal(s.netPct, 2);
  assert.equal(s.verdict, "normal");
});

test("si no ve costos, ordena por kilos y no da plata", () => {
  const s = summarizeControl(rows.map((r) => ({ ...r, cost: null })));
  assert.equal(s.netValue, null);
  assert.equal(s.worst[0].name, "Vacío");
});

test("conteo: solo lo que escribió, contado menos sistema", () => {
  const parse = (x: string) => (Number.isFinite(Number(x.replace(",", "."))) ? Number(x.replace(",", ".")) : null);
  const c = countResult(rows, { v: "1,5", n: "", f: "0" }, parse);
  assert.equal(c.items.length, 2);
  assert.equal(c.missingKg, 1.5);
  assert.equal(c.extraKg, 6);
  assert.equal(c.value, -1.5 * 12000 + 6 * 8000);
});
