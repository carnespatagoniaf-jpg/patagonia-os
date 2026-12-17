import assert from "node:assert/strict";
import { test } from "node:test";
import type { Product } from "@patagonia/domain";
import { withCheckDigit } from "./label-template";
import { resolvePilotScale, takePilotChoice, verifiedUnitDivisor, verifyTemplates, type PilotScale } from "./pilot-decode";

const products = [
  { id: "a", code: "004", name: "Asado", unit: "kg", priceRetail: 10000 },
  { id: "b", code: "007", name: "Vacío", unit: "kg", priceRetail: 14000 },
] as Product[];
const duplicate = "2000050215186";
const profile = (key: string, format: string, productId = "a", brand = "Systel", plu = 5): PilotScale => ({
  name: key, revision: 1, totalMode: brand === "Kretz" ? "charge" : "items",
  active: true, readAt: null, repeatWindowMinutes: 3,
  profile: { scaleKey: key, brand, weighedFormat: format, unitFormat: null,
    totalFormat: brand === "Kretz" ? "22998IIIIIII" : "23AAIIIIIIII",
    amountDecimals: brand === "Kretz" ? 2 : 0, genericCodes: [],
    catalog: [{ code: plu, name: "PLU", saleType: "P", prices: [10000], eanType: null, eanConfig: null }] },
  links: [{ code: plu, kind: "product", productId }],
});

test("una Aura y una Systel leen sus propias etiquetas y conservan el TOTAL de cada equipo", () => {
  const aura = profile("Aura", "22PPPIIIIIII", "a", "Kretz");
  const systel = profile("Systel", "20PPPPCCCCCC", "b");
  const scanAura = resolvePilotScale(withCheckDigit("220050107000"), [aura, systel], products);
  const scanSystel = resolvePilotScale(duplicate, [aura, systel], products);
  assert.equal(scanAura.kind, "match");
  assert.equal(scanSystel.kind, "match");
  assert.equal(scanAura.choice.setup.name, "Aura");
  assert.equal(scanSystel.choice.setup.name, "Systel");
  const total = resolvePilotScale(withCheckDigit("229980107000"), [aura], products);
  assert.equal(total.kind, "match");
  assert.deepEqual(total.choice.effect, { kind: "total", amount: 1070, articles: null });
  assert.equal(total.choice.setup.totalMode, "charge");
  const sTotal = resolvePilotScale(withCheckDigit("230100001070"), [systel], products);
  assert.equal(sTotal.kind, "match");
  assert.equal(sTotal.choice.setup.totalMode, "items");
});

test("ambigüedad de 0,215 kg frente a 21,518 kg: ninguna lectura automática", () => {
  const result = resolvePilotScale(duplicate, [profile("Corto", "20PPPPCCCCII"), profile("Largo", "20PPPPCCCCCC")], products);
  assert.equal(result.kind, "choose");
  assert.deepEqual(result.choices.map((c) => c.effect.kind === "item" ? c.effect.item.quantity : 0), [.215, 21.518]);
});

test("mismo PLU y peso con distinto producto/stock requiere elegir, en cualquier orden", () => {
  const a = profile("Balanza A", "20PPPPCCCCCC", "a");
  const b = profile("Balanza B", "20PPPPCCCCCC", "b");
  const ordered = resolvePilotScale(duplicate, [a, b], products);
  assert.equal(ordered.kind, "choose");
  assert.deepEqual(ordered, resolvePilotScale(duplicate, [b, a], products));
  assert.deepEqual(ordered.choices.map((c) => c.effect.kind === "item" ? c.effect.item.productId : ""), ["a", "b"]);
  const same = resolvePilotScale(duplicate, [a, profile("otra igual", "20PPPPCCCCCC", "a")], products);
  assert.equal(same.kind, "match");
});

test("los formatos con misma cantidad y distinto importe Kretz requieren elegir", () => {
  const a = profile("A", "20PPPPCCCCII", "a", "Kretz");
  const b = { ...a, profile: { ...a.profile, scaleKey: "B", amountDecimals: 1 } };
  assert.equal(resolvePilotScale(duplicate, [a, b], products).kind, "choose");
});

test("confirmar consume la opción una sola vez; cancelar o cambiar de sucursal no aplica nada", () => {
  const result = resolvePilotScale(duplicate, [profile("A", "20PPPPCCCCII"), profile("B", "20PPPPCCCCCC")], products);
  assert.equal(result.kind, "choose");
  const pending: { current: { scope: string; choices: typeof result.choices } | null } = { current: { scope: "norte", choices: result.choices } };
  assert.equal(takePilotChoice(pending, "centro", () => true), null);
  assert.ok(takePilotChoice(pending, "norte", (c) => c.setup.name === "B"));
  assert.equal(takePilotChoice(pending, "norte", () => true), null);
  pending.current = { scope: "norte", choices: result.choices };
  pending.current = null;
  assert.equal(takePilotChoice(pending, "norte", () => true), null);
});

test("una sola muestra que coincide con varios formatos exige una segunda", () => {
  const formats = ["22AAIIIIIIII", "22BBIIIIIIII", "22AAAIIIIIII"];
  const sample = { barcode: withCheckDigit("220100001070"), amount: 1070 };
  assert.deepEqual(verifyTemplates("total", formats, [sample], 0), formats);
  const second = { barcode: withCheckDigit("220210001070"), amount: 10001070 };
  assert.deepEqual(verifyTemplates("total", formats, [sample, second], 0), formats.slice(0, 2));
  assert.deepEqual(verifyTemplates("weighed", ["20PPPPCCCCII", "20PPPPCCCCCC"], [{ barcode: duplicate, plu: 5, quantity: .215, amount: 18 }], 0), ["20PPPPCCCCII"]);
  assert.deepEqual(verifyTemplates("weighed", formats, [{ barcode: duplicate.slice(0, -1) + "0", plu: 5, quantity: .215 }], 0), []);
});

test("el divisor verificado distingue 1.000 unidades de una unidad", () => {
  const format = "21PPPPCCCCCC";
  const code = withCheckDigit("210005001000");
  const single = [{ barcode: code, plu: 5, quantity: 1 }];
  const thousand = [{ barcode: code, plu: 5, quantity: 1000 }];
  assert.equal(verifiedUnitDivisor(format, single), 1000);
  assert.equal(verifiedUnitDivisor(format, thousand), 1);
  const unit = profile("Unitarios", format);
  unit.profile = { ...unit.profile, weighedFormat: null, unitFormat: format,
    catalog: unit.profile.catalog.map((i) => ({ ...i, saleType: "U" })) };
  const unitProducts = products.map((p) => ({ ...p, unit: "unit" as const }));
  for (const [unitDivisor, quantity] of [[1, 1000], [1000, 1]] as const) {
    const result = resolvePilotScale(code, [{ ...unit, unitDivisor }], unitProducts);
    assert.equal(result.kind, "match");
    assert.equal(result.choice.effect.kind === "item" && result.choice.effect.item.quantity, quantity);
  }
});

test("un comercial usa sus códigos comunes fuera de los patrones verificados", () => {
  assert.equal(resolvePilotScale(withCheckDigit("779123456789"), [profile("S", "20PPPPCCCCCC")], products).kind, "not_scale");
});
