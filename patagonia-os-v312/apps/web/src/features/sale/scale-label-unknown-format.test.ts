import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Product } from "@patagonia/domain";
import { DEFAULT_SCALE_CONFIG, type ScaleConfig } from "./scale-barcode";
import { resolveScaleLabel, unknownFormatReadings, UNKNOWN_FORMAT_CANDIDATES } from "./scale-label-resolver";
import { resolveScan } from "./scan-resolve";

/**
 * Sucursal SIN formato de balanza guardado (11/12/2026). REAL Don Roque 09/12: su Systel imprimió
 * "2000050331503" (20 + producto 0005 + importe 033150) = CUADRIL 1,300 kg $33.150. Con el formato de fábrica de Kretz
 * (1-5-5) Mostrador lo leía 3,315 kg de CUADRIL y cobraba $84.532,50 sin avisar.
 * Regla: sin formato conocido ninguna etiqueta se cobra sola; se muestran las lecturas con sentido y lo elegido queda
 * guardado (learn).
 */

const product = (code: string, name: string, unit: "kg" | "unit", priceRetail: number) =>
  ({ id: `id-${code}`, code, name, unit, priceRetail, active: true }) as unknown as Product;

function withCheck(first12: string): string {
  const d = first12.split("").map(Number);
  const sum = d.reduce((acc, x, i) => acc + x * (i % 2 === 0 ? 1 : 3), 0);
  return first12 + ((10 - (sum % 10)) % 10);
}

const cuadril = product("5", "CUADRIL", "kg", 25500);
const colita = product("6", "COLITA DE CUADRIL", "kg", 27500);
const donRoque = [cuadril, colita];
const SYSTEL_IMPORTE: ScaleConfig = { prefixLength: 2, pluLength: 4, weightLength: 6, weightDivisor: 1, totalLength: 13, payloadType: "amount" };

describe("Sucursal sin formato: nunca se cobra con el de fábrica sin preguntar", () => {
  it("Don Roque: el error de hoy con el de fábrica (3,315 kg, $84.532,50)", () => {
    const r = resolveScan("2000050331503", donRoque, DEFAULT_SCALE_CONFIG);
    assert.equal(r.type, "label");
    if (r.type === "label") assert.equal(r.quantity, 3.315);
  });

  it("Don Roque: no se agrega nada; entre las opciones está CUADRIL $33.150 con el formato de su Systel", () => {
    const r = resolveScaleLabel("2000050331503", { products: donRoque, config: DEFAULT_SCALE_CONFIG, calibrated: false, setups: [], configStatus: "ready" });
    assert.equal(r.type, "ambiguous");
    if (r.type !== "ambiguous") return;
    const right = r.options.find((o) => o.pick.type === "label" && o.pick.amount === 33150);
    assert.ok(right, JSON.stringify(r.options.map((o) => o.title)));
    assert.equal(right!.pick.type === "label" && right!.pick.product.code, "5");
    assert.equal(right!.pick.type === "label" && right!.pick.quantity, 1.3);
    assert.deepEqual(right!.learn, SYSTEL_IMPORTE);
    assert.match(r.note ?? "", /no tiene guardado el formato/);
    // La lectura equivocada también aparece (la persona la descarta mirando el papel), pero NUNCA se agregó sola.
    assert.ok(r.options.some((o) => o.pick.type === "label" && o.pick.quantity === 3.315));
  });

  it("Don Roque: con el formato aprendido, la etiqueta entra sola y cobra $33.150", () => {
    const r = resolveScaleLabel("2000050331503", { products: donRoque, config: SYSTEL_IMPORTE, calibrated: true, setups: [], configStatus: "ready" });
    assert.equal(r.type, "scan");
    if (r.type !== "scan" || r.resolution.type !== "label") return assert.fail(JSON.stringify(r));
    assert.equal(r.resolution.product.code, "5");
    assert.equal(r.resolution.amount, 33150);
    assert.equal(r.resolution.quantity, 1.3);
  });

  it("TripleS (E15): MUZARELLA 0,175 kg no entra como 0,017 kg; la opción buena aprende 20 + producto 4 + gramos 6", () => {
    const muza = product("123", "MUZARELLA PUNTA DA", "kg", 10000);
    const r = resolveScaleLabel("2001230001759", { products: [muza], config: DEFAULT_SCALE_CONFIG, calibrated: false, setups: [], configStatus: "ready" });
    assert.equal(r.type, "ambiguous");
    if (r.type !== "ambiguous") return;
    const right = r.options.find((o) => o.pick.type === "label" && o.pick.quantity === 0.175);
    assert.ok(right);
    assert.deepEqual(right!.learn, { prefixLength: 2, pluLength: 4, weightLength: 6, weightDivisor: 1000, totalLength: 13, payloadType: "weight" });
  });

  it("una sola lectura con sentido igual se confirma una vez (no se cobra sola)", () => {
    // Kretz de fábrica 1-5-5: "2 00005 01300 x" = CUADRIL 1,300 kg. El resto de los formatos no da nada con sentido.
    const code = withCheck("200005013000");
    const readings = unknownFormatReadings(code, [cuadril]);
    assert.ok(readings.length >= 1);
    const r = resolveScaleLabel(code, { products: [cuadril], config: DEFAULT_SCALE_CONFIG, calibrated: false, setups: [], configStatus: "ready" });
    assert.equal(r.type, "ambiguous");
    if (r.type === "ambiguous") assert.equal(r.options.length, readings.length);
  });

  it("lecturas iguales con formatos distintos se muestran una sola vez", () => {
    const r = unknownFormatReadings("2000050331503", donRoque);
    const keys = r.map((x) => `${x.choice.product.id}|${x.choice.quantity}|${x.choice.amount ?? ""}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  it("código que no es de balanza, mal leído o de un producto: no pregunta nada", () => {
    const ctx = { products: [...donRoque, product("2000050331503", "CODIGO PROPIO", "unit", 10)], config: DEFAULT_SCALE_CONFIG, calibrated: false, setups: [], configStatus: "ready" as const };
    const own = resolveScaleLabel("2000050331503", ctx);
    assert.equal(own.type, "scan");
    assert.equal(unknownFormatReadings("2000050331504", donRoque).length, 0, "verificador incorrecto");
    assert.equal(unknownFormatReadings("7790001000014", donRoque).length, 0, "código comercial");
  });

  it("producto que no existe con ningún formato: el aviso de siempre (no ofrece nada)", () => {
    const r = resolveScaleLabel("2000990331501", { products: donRoque, config: DEFAULT_SCALE_CONFIG, calibrated: false, setups: [], configStatus: "ready" });
    assert.notEqual(r.type, "ambiguous");
  });

  it("sucursal calibrada: sin cambios (no pregunta)", () => {
    const M2: ScaleConfig = { prefixLength: 2, pluLength: 3, weightLength: 7, weightDivisor: 100, totalLength: 13, payloadType: "amount" };
    const r = resolveScaleLabel("2000050331503", { products: donRoque, config: M2, calibrated: true, setups: [], configStatus: "ready" });
    assert.notEqual(r.type, "ambiguous");
  });

  it("los candidatos son formatos válidos de 13 cifras (con o sin una cifra reservada antes del verificador), sin repetidos", () => {
    const keys = UNKNOWN_FORMAT_CANDIDATES.map(({ config: c }) => JSON.stringify(c));
    assert.equal(new Set(keys).size, keys.length);
    for (const { config: c } of UNKNOWN_FORMAT_CANDIDATES) assert.ok([11, 12].includes(c.prefixLength + c.pluLength + c.weightLength) && c.totalLength === 13);
  });
});
