import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readCost, readRetailPrice } from "./retail-price";

describe("precio minorista desde Stock", () => {
  it("lee pesos, coma decimal, miles locales y valores precargados", () => {
    for (const [text, expected] of [["0", 0], ["12.500,50", 12500.5], ["12.500", 12500], ["12500.50", 12500.5], [" 12500,5 ", 12500.5], ["1.000.000.000", 1e9]] as const) {
      assert.equal(readRetailPrice(text), expected, text);
    }
  });
  it("rechaza vacío, negativos, separadores inválidos y valores no finitos o fuera de rango", () => {
    for (const text of ["", " ", "-1", "NaN", "Infinity", "1e3", "1,2,3", "1.23.456", "1,000.50", "texto", "1000000001", "12,345", "1 000"]) {
      assert.throws(() => readRetailPrice(text), undefined, text);
    }
  });
});

describe("costo desde Stock", () => {
  it("acepta los mismos formatos monetarios que el precio", () => {
    for (const text of ["0", "12.500,50", "12500.50", "1.000.000.000"]) {
      assert.equal(readCost(text), readRetailPrice(text));
    }
  });
  it("rechaza valores inválidos", () => {
    for (const text of ["", "-1", "12,345", "NaN", "1000000001"]) {
      assert.throws(() => readCost(text), undefined, text);
    }
  });
});
