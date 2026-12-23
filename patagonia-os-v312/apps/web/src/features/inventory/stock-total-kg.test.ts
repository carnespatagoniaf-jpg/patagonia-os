import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateStockTotalKg, stockTotalKg, type StockTotalKgProduct } from "./stock-total-kg";

describe("stock-total-kg", () => {
  it("suma productos activos en kg con stock propio (incluyendo envasados en kg)", () => {
    const products: StockTotalKgProduct[] = [
      { active: true, unit: "kg", stock: 120.5, stockSourceId: null },
      { active: undefined, unit: "kg", stock: 34.25, stockSourceId: undefined },
      // Producto envasado registrado en kg
      { active: true, unit: "kg", stock: 15.125, stockSourceId: null }
    ];

    const summary = calculateStockTotalKg(products);
    assert.equal(summary.totalKg, 169.875);
    assert.equal(summary.kgProducts, 3);
    assert.equal(stockTotalKg(products), 169.875);
  });

  it("excluye productos registrados por unidad y por caja", () => {
    const products: StockTotalKgProduct[] = [
      { active: true, unit: "kg", stock: 50, stockSourceId: null },
      { active: true, unit: "unit", stock: 200, stockSourceId: null },
      { active: true, unit: "box", stock: 12, stockSourceId: null }
    ];

    const summary = calculateStockTotalKg(products);
    assert.equal(summary.totalKg, 50);
    assert.equal(summary.kgProducts, 1);
  });

  it("excluye presentaciones vinculadas a otro producto para no contar dos veces", () => {
    const products: StockTotalKgProduct[] = [
      // Principal en kg
      { active: true, unit: "kg", stock: 80, stockSourceId: null },
      // Presentación oferta en kg que descuenta del principal
      { active: true, unit: "kg", stock: 80, stockSourceId: "principal-1" },
      // Presentación cajón vinculada al principal
      { active: true, unit: "box", stock: 5.333, stockSourceId: "principal-1" }
    ];

    const summary = calculateStockTotalKg(products);
    assert.equal(summary.totalKg, 80);
    assert.equal(summary.kgProducts, 1);
  });

  it("excluye productos inactivos y no resta stock negativo", () => {
    const products: StockTotalKgProduct[] = [
      { active: true, unit: "kg", stock: 42.3, stockSourceId: null },
      { active: false, unit: "kg", stock: 100, stockSourceId: null },
      { active: true, unit: "kg", stock: -7.5, stockSourceId: null },
      { active: true, unit: "kg", stock: 0.1, stockSourceId: null },
      { active: true, unit: "kg", stock: 0.2, stockSourceId: null }
    ];

    const summary = calculateStockTotalKg(products);
    assert.equal(summary.totalKg, 42.6);
    assert.equal(summary.kgProducts, 4);
  });

  it("devuelve 0 cuando no hay productos en kg", () => {
    const summary = calculateStockTotalKg([
      { active: true, unit: "unit", stock: 10, stockSourceId: null }
    ]);
    assert.deepEqual(summary, { totalKg: 0, kgProducts: 0 });
  });
});
