import assert from "node:assert/strict";
import test from "node:test";
import { checkStandardCatalog, decodeStandardItem, matchesStandardLabel } from "../sale/standard-item-barcode";
import { provisionItemBarcode, type ItemBarcodePort, type ItemBarcodeSettings } from "./provision-item-barcode";

const format = { prefix: "20", pluDigits: 4, gramsDigits: 6 };
const configured: ItemBarcodeSettings = { format, printsItemBarcode: true, payload: "grams" };
const old: ItemBarcodeSettings = { format: { prefix: "21", pluDigits: 5, gramsDigits: 5 }, printsItemBarcode: true, payload: "grams" };
const device = { model: "balanza simulada", firmware: "1.0", binding: "usb:equipo-1" };

test("un único código entrega el PLU 50 y 215 gramos, sin identificar una marca", () => {
  assert.deepEqual(decodeStandardItem("2000500002151", format, 31000), { plu: 50, grams: 215 });
  assert.equal(decodeStandardItem("2000500002156", format, 31000), null);
  assert.equal(decodeStandardItem("2000500002151", { ...format, prefix: "21" }, 31000), null);
  assert.equal(decodeStandardItem("2000500002151", format, 214), null);
  assert.equal(matchesStandardLabel("2000500002151", format, 31000, { plu: 50, grams: 215 }), true);
  assert.equal(matchesStandardLabel("2000500002151", format, 31000, { plu: 50, grams: 21518 }), false);
});

test("detecta PLU que no entran y colisiones tras normalizar ceros", () => {
  const result = checkStandardCatalog(format, ["50", "0050", "54321", "0", "ABC"]);
  assert.deepEqual(result.invalid, ["54321", "0", "ABC"]);
  assert.deepEqual(result.collisions, ["0050"]);
  assert.equal(result.byPlu.get(50), "50");
});

function fake(initial: ItemBarcodeSettings = old) {
  let settings = initial;
  let writes = 0;
  const port: ItemBarcodePort = {
    identify: async () => device,
    read: async () => settings,
    canWrite: () => true,
    write: async (_device, desired) => { writes++; settings = { format: desired, printsItemBarcode: true, payload: "grams" }; },
  };
  return { port, writes: () => writes };
}

test("configura una vez y relee; reconectar con el formato correcto no escribe", async () => {
  const { port, writes } = fake();
  assert.deepEqual(await provisionItemBarcode(port, device, format, ["50"]), { status: "configured", previous: old });
  assert.deepEqual(await provisionItemBarcode(port, device, format, ["50"]), { status: "already_configured" });
  assert.equal(writes(), 1);
});

test("no escribe si el catálogo no entra, no se identifica la unidad o falta soporte", async () => {
  const { port, writes } = fake();
  assert.equal((await provisionItemBarcode(port, device, format, ["10000"])).status, "incompatible_catalog");
  assert.equal((await provisionItemBarcode(port, { ...device, binding: "usb:equipo-2" }, format, ["50"])).status, "identity_mismatch");
  assert.equal((await provisionItemBarcode({ ...port, canWrite: () => false }, device, format, ["50"])).status, "unsupported");
  assert.equal((await provisionItemBarcode({ ...port, read: async () => null }, device, format, ["50"])).status, "unreadable");
  assert.equal(writes(), 0);
});

test("una respuesta sin relectura coincidente no se toma como éxito", async () => {
  const { port } = fake();
  assert.deepEqual(await provisionItemBarcode({ ...port, write: async () => {} }, device, format, ["50"]),
    { status: "unverified_write", previous: old });
  assert.deepEqual(await provisionItemBarcode({ ...port, write: async () => { throw new Error("sin respuesta"); } },
    device, format, ["50"]), { status: "unverified_write", previous: old });
});

test("si se cambia de unidad entre la conexión y la relectura, no se confirma la escritura", async () => {
  const { port, writes } = fake();
  let reads = 0;
  port.identify = async () => ++reads < 3 ? device : { ...device, binding: "usb:equipo-2" };
  assert.equal((await provisionItemBarcode(port, device, format, ["50"])).status, "unverified_write");
  assert.equal(writes(), 1);
});

test("leer el formato no es suficiente si la balanza no imprime un código por artículo", async () => {
  const { port, writes } = fake({ ...configured, printsItemBarcode: false });
  assert.equal((await provisionItemBarcode(port, device, format, ["50"])).status, "configured");
  assert.equal(writes(), 1);
});

test("no confunde peso con importe aunque coincidan prefijo y cantidad de dígitos", async () => {
  const { port, writes } = fake({ ...configured, payload: "other" });
  assert.equal((await provisionItemBarcode(port, device, format, ["50"])).status, "configured");
  assert.equal(writes(), 1);
});