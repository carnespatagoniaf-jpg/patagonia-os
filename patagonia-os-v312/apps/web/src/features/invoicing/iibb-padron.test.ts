import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePadronLine, perceptionFor, readPadron } from "./iibb-padron";

test("lee renglones de padrón en distintos formatos", () => {
  // Estilo ARBA: régimen;publicación;desde;hasta;CUIT;tipo;alta;cambio;alícuota;grupo
  assert.deepEqual(parsePadronLine("P;25112026;01122026;31122026;30712345678;D;S;N;2,50;00;"), { cuit: "30712345678", rate: 2.5, validFrom: "2026-12-01", validTo: "2026-12-31" });
  // CSV simple: CUIT, alícuota, desde, hasta (con barras y punto decimal)
  assert.deepEqual(parsePadronLine("20-12345678-9;1.75;01/12/2026;31/12/2026"), { cuit: "20123456789", rate: 1.75, validFrom: "2026-12-01", validTo: "2026-12-31" });
  // Coma como separador y como decimal en el mismo renglón
  assert.deepEqual(parsePadronLine("30712345678,3,00,01122026,31122026"), { cuit: "30712345678", rate: 3, validFrom: "2026-12-01", validTo: "2026-12-31" });
  assert.equal(parsePadronLine("encabezado;sin;datos"), null);
  assert.equal(parsePadronLine("30712345678;45,00;01122026;31122026"), null); // alícuota imposible
});

test("del archivo entero se queda solo con los clientes", () => {
  const text = ["P;25112026;01122026;31122026;30712345678;D;S;N;2,50;00;", "P;25112026;01122026;31122026;20999999990;D;S;N;1,00;00;", "basura", ""].join("\n");
  const r = readPadron(text, new Set(["30712345678"]));
  assert.equal(r.read, 2);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.rows.map((x) => x.cuit), ["30712345678"]);
});

test("percepción: base, mínimo y alícuota del padrón o por defecto", () => {
  const setting = { minBase: 1000, baseKind: "neto" as const, defaultRate: null };
  assert.deepEqual(perceptionFor({ net: 10000, total: 12100 }, setting, 2.5), { base: 10000, rate: 2.5, amount: 250 });
  assert.equal(perceptionFor({ net: 500, total: 605 }, setting, 2.5), null);
  assert.equal(perceptionFor({ net: 10000, total: 12100 }, setting, null), null);
  assert.deepEqual(perceptionFor({ net: 10000, total: 12100 }, { ...setting, baseKind: "total", defaultRate: 1 }, null), { base: 12100, rate: 1, amount: 121 });
});
