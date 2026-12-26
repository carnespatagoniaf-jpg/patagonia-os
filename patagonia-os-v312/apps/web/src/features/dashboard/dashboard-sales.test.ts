import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDashboardSales, type DashboardAccountRef } from "./dashboard-sales";

const ACCOUNTS: DashboardAccountRef[] = [
  { id: "acc-cash", paymentMethod: "cash" },
  { id: "acc-qr", paymentMethod: "qr" },
  { id: "acc-digital", paymentMethod: "digital" },
  { id: "acc-debit", paymentMethod: "debit" },
  { id: "acc-credit", paymentMethod: "credit" },
  { id: "acc-transfer", paymentMethod: "transfer" },
  { id: "acc-bank", paymentMethod: "bank_province" },
  { id: "acc-other" }
];

const DATES = [
  "2026-12-18",
  "2026-12-19",
  "2026-12-20",
  "2026-12-21",
  "2026-12-22",
  "2026-12-23",
  "2026-12-24"
];

function sumMethods(items: { amount: number }[]) {
  return Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
}

describe("dashboard-sales", () => {
  it("pago dividido entre dos medios cierra con Vendido hoy y Cobrado hoy", () => {
    const res = buildDashboardSales({
      dates: DATES,
      mostradorSales: [
        { date: "2026-12-24", accountId: "acc-cash", amount: 15000 },
        { date: "2026-12-24", accountId: "acc-qr", amount: 10000 }
      ],
      shiftSales: [],
      customerCharges: [],
      customerPayments: [],
      accounts: ACCOUNTS
    });

    assert.equal(res.today.mostrador, 25000);
    assert.equal(res.today.soldTotal, 25000);
    assert.equal(res.today.collectedTotal, 25000);
    assert.deepEqual(res.today.soldByMethod, [
      { label: "Efectivo", amount: 15000 },
      { label: "Mercado Pago / QR", amount: 10000 }
    ]);
    assert.equal(sumMethods(res.today.soldByMethod), res.today.soldPaidTotal);
    assert.equal(sumMethods(res.today.collectedByMethod), res.today.collectedTotal);
  });

  it("venta a cuenta cobrada otro día no se cuenta dos veces como venta", () => {
    const res = buildDashboardSales({
      dates: DATES,
      mostradorSales: [],
      shiftSales: [],
      customerCharges: [{ date: "2026-12-21", amount: 42000 }],
      customerPayments: [{ date: "2026-12-24", accountId: "acc-transfer", amount: 42000 }],
      accounts: ACCOUNTS
    });

    const chargeDay = res.days.find((d) => d.date === "2026-12-21")!;
    assert.equal(chargeDay.onAccount, 42000);
    assert.equal(chargeDay.soldTotal, 42000);
    assert.equal(chargeDay.soldPaidTotal, 0);
    assert.deepEqual(chargeDay.soldByMethod, []);
    assert.equal(chargeDay.collectedTotal, 0);

    // El día del cobro: Vendido hoy = 0, Cobrado hoy = 42000 por Transferencia.
    assert.equal(res.today.soldTotal, 0);
    assert.equal(res.today.onAccount, 0);
    assert.equal(res.today.debtPayments, 42000);
    assert.equal(res.today.collectedTotal, 42000);
    assert.deepEqual(res.today.soldByMethod, []);
    assert.deepEqual(res.today.collectedByMethod, [{ label: "Transferencia", amount: 42000 }]);

    // En el período de 7 días tampoco se duplica la venta.
    assert.equal(res.period.soldTotal, 42000);
    assert.equal(res.period.onAccount, 42000);
    assert.equal(res.period.debtPayments, 42000);
    assert.equal(res.period.collectedTotal, 42000);
  });

  it("una devolución resta en el día y su medio de pago sigue cerrando con el total", () => {
    const res = buildDashboardSales({
      dates: DATES,
      mostradorSales: [
        { date: "2026-12-24", accountId: "acc-debit", amount: 18000 },
        { date: "2026-12-24", accountId: "acc-cash", amount: -3500 }
      ],
      shiftSales: [],
      customerCharges: [],
      customerPayments: [],
      accounts: ACCOUNTS
    });

    assert.equal(res.today.mostrador, 14500);
    assert.equal(res.today.soldTotal, 14500);
    assert.equal(res.today.collectedTotal, 14500);
    assert.deepEqual(res.today.soldByMethod, [
      { label: "Débito", amount: 18000 },
      { label: "Efectivo", amount: -3500 }
    ]);
    assert.equal(sumMethods(res.today.soldByMethod), res.today.soldPaidTotal);
    assert.equal(sumMethods(res.today.collectedByMethod), res.today.collectedTotal);
  });

  it("un día con operaciones de los tres orígenes y cobro de deuda cierra en todos los subtotales", () => {
    const res = buildDashboardSales({
      dates: DATES,
      mostradorSales: [
        { date: "2026-12-24", accountId: "acc-cash", amount: 50000 },
        { date: "2026-12-24", accountId: "acc-digital", amount: 20000 }
      ],
      shiftSales: [
        { date: "2026-12-24", accountId: "acc-credit", amount: 12000 },
        { date: "2026-12-24", accountId: "acc-bank", amount: 8000 }
      ],
      customerCharges: [{ date: "2026-12-24", amount: 30000 }],
      customerPayments: [
        { date: "2026-12-24", accountId: "acc-other", amount: 15000 }
      ],
      accounts: ACCOUNTS
    });

    const t = res.today;
    assert.equal(t.mostrador, 70000);
    assert.equal(t.turnos, 20000);
    assert.equal(t.onAccount, 30000);
    assert.equal(t.soldTotal, 120000);
    assert.equal(t.soldPaidTotal, 90000);
    assert.equal(t.debtPayments, 15000);
    assert.equal(t.collectedTotal, 105000);
    assert.equal(t.hasBothMostradorAndTurnos, true);

    // Subtotales de origen cierran con soldTotal.
    assert.equal(t.mostrador + t.turnos + t.onAccount, t.soldTotal);
    // Medios de pago de ventas + a cuenta corriente cierran con soldTotal.
    assert.equal(sumMethods(t.soldByMethod) + t.onAccount, t.soldTotal);
    // Medios de pago de lo cobrado cierran con collectedTotal.
    assert.equal(sumMethods(t.collectedByMethod), t.collectedTotal);
    // "A cuenta corriente" nunca aparece como medio de pago.
    assert.equal(t.soldByMethod.some((m) => m.label.toLowerCase().includes("cuenta")), false);
    assert.equal(t.collectedByMethod.some((m) => m.label.toLowerCase().includes("cuenta")), false);
  });

  it("si hay operaciones en Mostrador y Turnos el mismo día, mantiene ambos orígenes visibles sin deduplicar", () => {
    const res = buildDashboardSales({
      dates: DATES,
      mostradorSales: [{ date: "2026-12-24", accountId: "acc-cash", amount: 10000 }],
      shiftSales: [{ date: "2026-12-24", accountId: "acc-cash", amount: 10000 }],
      customerCharges: [],
      customerPayments: [],
      accounts: ACCOUNTS
    });

    assert.equal(res.today.mostrador, 10000);
    assert.equal(res.today.turnos, 10000);
    assert.equal(res.today.soldTotal, 20000);
    assert.equal(res.today.hasBothMostradorAndTurnos, true);
  });

  it("ignora fechas fuera de la ventana de 7 días en el resumen del período", () => {
    const res = buildDashboardSales({
      dates: DATES,
      mostradorSales: [
        { date: "2026-12-10", accountId: "acc-cash", amount: 99999 },
        { date: "2026-12-24", accountId: "acc-cash", amount: 5000 }
      ],
      shiftSales: [],
      customerCharges: [],
      customerPayments: [],
      accounts: ACCOUNTS
    });

    assert.equal(res.period.soldTotal, 5000);
    assert.equal(res.today.soldTotal, 5000);
  });
});
