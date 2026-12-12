import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryIcon, groupForHome, initials } from "./category-look";

test("ícono por nombre de rubro", () => {
  assert.equal(categoryIcon("Almacén"), "almacen");
  assert.equal(categoryIcon("Bebidas"), "bebidas");
  assert.equal(categoryIcon("Vinos y cervezas"), "vinos");
  assert.equal(categoryIcon("Lácteos"), "lacteos");
  assert.equal(categoryIcon("Carnicería"), "carniceria");
  assert.equal(categoryIcon("Fiambrería al corte"), "fiambreria");
  assert.equal(categoryIcon("Verdulería"), "verduleria");
  assert.equal(categoryIcon("Perfumería"), "perfumeria");
  assert.equal(categoryIcon("Mascotas"), "mascotas");
  assert.equal(categoryIcon(null), "otros");
  assert.equal(categoryIcon("Cosas raras"), "otros");
});

test("iniciales", () => {
  assert.equal(initials("Yerba mate Don Anselmo 1 kg"), "YM");
  assert.equal(initials("Asado"), "AS");
});

test("la pantalla Todo: los primeros de cada rubro, en el orden de los rubros, y los sin rubro al final", () => {
  const cats = [{ id: "a", name: "Almacén" }, { id: "b", name: "Bebidas" }, { id: "x", name: "Vacío" }];
  const prods = [{ id: 1, categoryId: "b" }, { id: 2, categoryId: "a" }, { id: 3, categoryId: "a" }, { id: 4, categoryId: "a" }, { id: 5, categoryId: null }];
  const g = groupForHome(prods, cats, 2);
  assert.deepEqual(g.map((x) => [x.id, x.total, x.items.map((i) => i.id)]), [["a", 3, [2, 3]], ["b", 1, [1]], ["", 1, [5]]]);
});
