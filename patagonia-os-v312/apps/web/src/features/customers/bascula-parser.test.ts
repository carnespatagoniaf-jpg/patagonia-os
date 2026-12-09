import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePlatformLine, parsePlatformText } from "./bascula-parser";

describe("báscula: lectura del indicador", () => {
  it("formato ST/US con unidad", () => {
    assert.deepEqual(parsePlatformLine("ST,GS,+0012.50kg"), { weightKg: 12.5, stable: true, line: "ST,GS,+0012.50kg" });
    assert.equal(parsePlatformLine("US,GS,+0012.48kg")?.stable, false);
  });

  it("número suelto, con espacios y con prefijo", () => {
    assert.equal(parsePlatformLine("   125.5 kg")?.weightKg, 125.5);
    assert.equal(parsePlatformLine("W:  125.50 kg")?.weightKg, 125.5);
    assert.equal(parsePlatformLine("+000125.5")?.weightKg, 125.5);
    assert.equal(parsePlatformLine("+000125.5")?.stable, null);
    assert.equal(parsePlatformLine("12,75 kg")?.weightKg, 12.75);
  });

  it("gramos se pasan a kilos", () => {
    assert.equal(parsePlatformLine("  1250 g")?.weightKg, 1.25);
  });

  it("negativo, libras, sin número o fuera de rango: null", () => {
    assert.equal(parsePlatformLine("-0003.20kg"), null);
    assert.equal(parsePlatformLine("- 3.20 kg"), null);
    assert.equal(parsePlatformLine("12.5 lb"), null);
    assert.equal(parsePlatformLine("OL"), null);
    assert.equal(parsePlatformLine("9999.9 kg"), null);
  });

  it("toma la última línea completa, no la cortada", () => {
    const text = "ST,GS,+0010.00kg\r\nST,GS,+0012.50kg\r\nST,GS,+00";
    assert.equal(parsePlatformText(text)?.weightKg, 12.5);
    assert.equal(parsePlatformText("ST,GS,+0012.50kg\r\n")?.weightKg, 12.5);
    assert.equal(parsePlatformText("ST,GS,+0012.5"), null);
    assert.equal(parsePlatformText(""), null);
  });

  it("cero es un peso válido (plataforma vacía)", () => {
    assert.equal(parsePlatformText("ST,GS,+0000.00kg\r\n")?.weightKg, 0);
  });
});
