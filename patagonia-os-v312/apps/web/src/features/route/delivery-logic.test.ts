import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addStop,
  formatWeekdays,
  isoWeekday,
  mapsLink,
  mergeSheet,
  moveStop,
  nextStopIndex,
  routeDraftError,
  routesForDay,
  sheetProgress,
  todayAR,
  type DeliveryRoute,
  type RouteSheet
} from "./delivery-logic";
import type { QueuedRouteSale } from "./route-logic";

const route = (over: Partial<DeliveryRoute>): DeliveryRoute => ({ id: "r", name: "R", vehicleId: null, weekdays: [], notes: null, active: true, stopCount: 0, ...over });

const sheet: RouteSheet = {
  routeId: "r1",
  name: "Quilmes",
  vehicleId: "camion1",
  date: "2026-12-01",
  loadedAt: "2026-12-01T10:00:00Z",
  stops: [
    { customerId: "a", name: "Rotisería", position: 1, balance: 10000, sold: 0, paid: 0, sales: 0, status: null },
    { customerId: "b", name: "Don José", position: 2, balance: 35000, sold: 85000, paid: 50000, sales: 1, status: null },
    { customerId: "c", name: "Almacén", position: 3, balance: 0, sold: 0, paid: 0, sales: 0, status: "no_estaba", visitNote: "Cerrado" }
  ]
};

const sale = (over: Partial<QueuedRouteSale>): QueuedRouteSale => ({
  clientId: "x", vehicleId: "camion1", customerId: "a", customerName: "Rotisería", lines: [], payments: [], total: 20000,
  createdAt: "2026-12-01T15:00:00Z", balanceBefore: 10000, status: "pending", ...over
});

describe("días de la semana", () => {
  it("isoWeekday: 1 = lunes, 7 = domingo", () => {
    assert.equal(isoWeekday("2026-11-30"), 1); // lunes
    assert.equal(isoWeekday("2026-12-01"), 2);
    assert.equal(isoWeekday("2026-12-06"), 7); // domingo
  });

  it("todayAR usa la hora de Argentina, no la UTC", () => {
    // 02:00 UTC del 2/12 = 23:00 del 1/12 en Argentina.
    assert.equal(todayAR(new Date("2026-12-02T02:00:00Z")), "2026-12-01");
    assert.equal(todayAR(new Date("2026-12-02T03:30:00Z")), "2026-12-02");
  });

  it("formatWeekdays", () => {
    assert.equal(formatWeekdays([]), "Sin día fijo");
    assert.equal(formatWeekdays([5, 2]), "Mar y Vie");
    assert.equal(formatWeekdays([1, 3, 5]), "Lun, Mié y Vie");
    assert.equal(formatWeekdays([1, 2, 3, 4, 5]), "Lun a Vie");
    assert.equal(formatWeekdays([1, 2, 3, 4, 5, 6, 7]), "Todos los días");
    assert.equal(formatWeekdays([6]), "Sáb");
  });
});

describe("routesForDay", () => {
  const routes = [
    route({ id: "1", name: "Quilmes", vehicleId: "c1", weekdays: [2, 5] }),
    route({ id: "2", name: "Berazategui", vehicleId: "c2", weekdays: [2] }),
    route({ id: "3", name: "Centro", vehicleId: null, weekdays: [1] }),
    route({ id: "4", name: "Viejo", vehicleId: "c1", weekdays: [2], active: false })
  ];

  it("el camión ve los suyos y los sin camión, los del día primero, sin los dados de baja", () => {
    const r = routesForDay(routes, "2026-12-01", "c1");
    assert.deepEqual(r.today.map((x) => x.id), ["1"]);
    assert.deepEqual(r.other.map((x) => x.id), ["3"]);
  });

  it("el dueño (sin camión elegido) ve todos", () => {
    const r = routesForDay(routes, "2026-12-01", null);
    assert.deepEqual(r.today.map((x) => x.name), ["Berazategui", "Quilmes"]);
  });
});

describe("mergeSheet: lo del teléfono que no subió", () => {
  it("suma la venta de la cola y la resta del saldo solo lo no cobrado", () => {
    const stops = mergeSheet(sheet, [sale({ payments: [{ accountId: "e", accountName: "Efectivo", amount: 5000 }] })], []);
    assert.equal(stops[0].sold, 20000);
    assert.equal(stops[0].paid, 5000);
    assert.equal(stops[0].sales, 1);
    assert.equal(stops[0].balance, 25000);
  });

  it("no cuenta dos veces una venta ya subida (la base ya la trae)", () => {
    const stops = mergeSheet(sheet, [sale({ customerId: "b", status: "sent", total: 85000 })], []);
    assert.equal(stops[1].sold, 85000);
    assert.equal(stops[1].balance, 35000);
  });

  it("ignora ventas de otro día o de otro camión", () => {
    const stops = mergeSheet(sheet, [sale({ createdAt: "2026-11-30T15:00:00Z" }), sale({ vehicleId: "camion2" })], []);
    assert.equal(stops[0].sold, 0);
  });

  it("la última marca pendiente gana, y null desmarca", () => {
    const marks = [
      { routeId: "r1", customerId: "a", date: "2026-12-01", status: "no_quiso" as const, note: "", markedAt: "2026-12-01T12:00:00Z" },
      { routeId: "r1", customerId: "a", date: "2026-12-01", status: "no_estaba" as const, note: "Persiana baja", markedAt: "2026-12-01T12:05:00Z" },
      { routeId: "r1", customerId: "c", date: "2026-12-01", status: null, note: "", markedAt: "2026-12-01T12:06:00Z" },
      { routeId: "r1", customerId: "b", date: "2026-11-30", status: "no_quiso" as const, note: "", markedAt: "2026-11-30T12:00:00Z" }
    ];
    const stops = mergeSheet(sheet, [], marks);
    assert.equal(stops[0].status, "no_estaba");
    assert.equal(stops[0].visitNote, "Persiana baja");
    assert.equal(stops[2].status, null);
    assert.equal(stops[1].status, null);
  });
});

describe("progreso del día", () => {
  it("cuenta hechas (vendió o se marcó), lo vendido y lo cobrado", () => {
    const p = sheetProgress(sheet.stops);
    assert.deepEqual(p, { done: 2, total: 3, sold: 85000, paid: 50000, notHome: 1, refused: 0 });
  });

  it("la próxima parada es la primera sin hacer", () => {
    assert.equal(nextStopIndex(sheet.stops), 0);
    assert.equal(nextStopIndex(sheet.stops.slice(1)), -1);
  });
});

describe("armar el recorrido", () => {
  const list = [
    { customerId: "a", name: "A", address: "", notes: "" },
    { customerId: "b", name: "B", address: "", notes: "" },
    { customerId: "c", name: "C", address: "", notes: "" }
  ];

  it("moveStop sube y baja, y en los bordes no hace nada", () => {
    assert.deepEqual(moveStop(list, 1, -1).map((s) => s.customerId), ["b", "a", "c"]);
    assert.deepEqual(moveStop(list, 1, 1).map((s) => s.customerId), ["a", "c", "b"]);
    assert.equal(moveStop(list, 0, -1), list);
    assert.equal(moveStop(list, 2, 1), list);
  });

  it("addStop no repite clientes", () => {
    assert.equal(addStop(list, { customerId: "a", name: "A", address: "", notes: "" }).length, 3);
    assert.equal(addStop(list, { customerId: "d", name: "D", address: "", notes: "" }).length, 4);
  });

  it("routeDraftError", () => {
    assert.match(routeDraftError("  ", list) ?? "", /nombre/);
    assert.match(routeDraftError("X", [...list, list[0]]) ?? "", /repetido/);
    assert.equal(routeDraftError("Quilmes", list), null);
  });

  it("mapsLink agrega la localidad si la dirección no la tiene", () => {
    assert.equal(mapsLink(""), null);
    assert.equal(mapsLink("Mitre 123", "Quilmes"), "https://www.google.com/maps/search/?api=1&query=Mitre%20123%2C%20Quilmes");
    assert.equal(mapsLink("Mitre 123, Quilmes", "quilmes"), "https://www.google.com/maps/search/?api=1&query=Mitre%20123%2C%20Quilmes");
  });
});
