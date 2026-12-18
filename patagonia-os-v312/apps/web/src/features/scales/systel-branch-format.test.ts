import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Product } from "@patagonia/domain";
import { DEFAULT_SCALE_CONFIG } from "../sale/scale-barcode";
import { labelTestResult } from "./label-test";
import { systelBranchFormat } from "./systel-branch-format";

const kg = (code: string, name: string) => ({ id: `id-${code}`, code, name, unit: "kg", priceRetail: 24900, active: true }) as unknown as Product;
const PUNTO_CARNE = { prefixLength: 2, pluLength: 3, weightLength: 7, weightDivisor: 1000, totalLength: 13, payloadType: "weight" as const };

describe("formato de la sucursal desde la Systel", () => {
  it("real Punto Carne 2 (02/12): 20 + producto en 3 cifras + kilos en 7; con el de fábrica se leía 220", () => {
    const d = systelBranchFormat("20PPPCCCCCCC", null);
    assert.deepEqual(d, { action: "guardar", template: "20PPPCCCCCCC", config: PUNTO_CARNE });
    const products = [kg("22", "tapa de asado"), kg("20", "asado")];
    // Tickets reales del 02/12: tapa de asado y asado, 0,215 kg cada uno.
    const tapa = labelTestResult("2002200002158", { products, config: PUNTO_CARNE });
    assert.equal(tapa?.ok, true);
    assert.match(tapa!.detail, /tapa de asado: 0,215 kg/);
    const asado = labelTestResult("2002000002150", { products, config: PUNTO_CARNE });
    assert.equal(asado?.ok, true);
    assert.match(asado!.detail, /^asado: 0,215 kg/);
    const antes = labelTestResult("2002200002158", { products, config: DEFAULT_SCALE_CONFIG });
    assert.equal(antes?.ok, false);
    assert.match(antes!.detail, /220/);
  });

  it("el formato más común (20PPPPCCCCCC) también se guarda", () => {
    const d = systelBranchFormat("20PPPPCCCCCC", null);
    assert.equal(d.action, "guardar");
    if (d.action === "guardar") assert.deepEqual([d.config.prefixLength, d.config.pluLength, d.config.weightLength], [2, 4, 6]);
  });

  it("nunca pisa un formato que la sucursal ya tiene", () => {
    assert.equal(systelBranchFormat("20PPPCCCCCCC", { ...DEFAULT_SCALE_CONFIG }).action, "distinto");
    assert.deepEqual(systelBranchFormat("20PPPCCCCCCC", { ...PUNTO_CARNE }), { action: "igual" });
  });

  it("sin formato, o uno que no se entiende sin suponer, no guarda nada", () => {
    assert.equal(systelBranchFormat(null, null).action, "nada");
    assert.equal(systelBranchFormat("  ", null).action, "nada");
    // Importe en vez de cantidad, o la cantidad antes que el producto.
    assert.equal(systelBranchFormat("20PPPPIIIIII", null).action, "nada");
    assert.equal(systelBranchFormat("20CCCCCCPPPP", null).action, "nada");
  });
});
