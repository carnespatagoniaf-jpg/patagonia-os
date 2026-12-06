import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTemplates, overMessage } from "./carcass-template-check";

const defaults = [
  { typeKey: "mediares", cutName: "Cuadrada", yieldPercent: 3 },
  { typeKey: "mediares", cutName: "Nalga", yieldPercent: 5.5 },
  { typeKey: "cerdo", cutName: "Lomo", yieldPercent: 2 }
];

test("cortes de siempre que pasan del 100 %: marca los repetidos y los que siguen de fábrica", () => {
  const templates = [
    { id: "a", cutName: "Cuadrada", yieldPercent: 3 },
    { id: "b", cutName: "cuadrada", yieldPercent: 2.91 },
    { id: "c", cutName: "Nalga", yieldPercent: 5.5 },
    { id: "d", cutName: "Grasa", yieldPercent: 90 }
  ];
  const r = checkTemplates(templates, defaults, "Vaca / media res");
  assert.equal(r.sum, 101.41);
  assert.equal(r.over, true);
  assert.deepEqual([...r.repeated].sort(), ["a", "b"]);
  assert.deepEqual([...r.untouched].sort(), ["a", "c"]);
});

test("los típicos de otro animal no cuentan como de fábrica", () => {
  const r = checkTemplates([{ id: "x", cutName: "Lomo", yieldPercent: 2 }], defaults, "Vaca / media res");
  assert.equal(r.over, false);
  assert.equal(r.untouched.size, 0);
});

test("el aviso dice cuánto suman y cuáles están repetidos", () => {
  assert.equal(
    overMessage(113.45, ["Cuadrada"]),
    'No se repartió: tus cortes de siempre suman 113,5 % de la res y no pueden pasar del 100 %. Repetidos: Cuadrada. Abrí "Cortes de siempre" y sacá los que sobran.'
  );
});
