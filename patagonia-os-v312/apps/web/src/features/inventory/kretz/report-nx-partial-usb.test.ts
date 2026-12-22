import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runKretzDiscovery, supportExchanges } from "./discovery";
import { kretzChecksum } from "./kretz-frame";
import { getKretzModel } from "./models";

const step = "test de conexión (Report USB, respuesta incompleta)";
type Reply = "fragmentada" | "solo inicio" | "silencio";

class ReportUsb57600 {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  probes = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  constructor(private reply: Reply) {}
  getInfo() { return { usbVendorId: 0x0403, usbProductId: 0x6001 }; }

  async open(options: SerialOptions) {
    if (this.readable) throw Object.assign(new Error("The port is already open."), { name: "InvalidStateError" });
    let reader!: ReadableStreamDefaultController<Uint8Array>;
    this.readable = new ReadableStream({ start: (c) => { reader = c; } });
    this.writable = new WritableStream({
      write: (bytes: Uint8Array) => {
        if (options.baudRate !== 57600 || options.stopBits !== 1) return;
        const request = String.fromCharCode(...bytes.slice(1, 8));
        if (!request.startsWith("C01")) return;
        const body = [0x07, ...Array.from(request, (c) => c.charCodeAt(0))];
        const tail = [...body.slice(1), ...kretzChecksum(body), 0x04];
        const enqueue = (ms: number, bytes: number[]) => this.timers.push(setTimeout(() => reader.enqueue(new Uint8Array(bytes)), ms));
        if (request !== "C010001") {
          enqueue(3, [...body, ...kretzChecksum(body), 0x04]);
          return;
        }
        this.probes++;
        if (this.reply === "silencio") return;
        enqueue(3, [0x07]);
        if (this.reply === "fragmentada" && this.probes === 2) enqueue(100, tail);
      }
    });
  }

  async close() {
    for (const timer of this.timers.splice(0)) clearTimeout(timer);
    this.readable = null;
    this.writable = null;
  }
}

async function discover(reply: Reply) {
  const port = new ReportUsb57600(reply);
  const record = await runKretzDiscovery(port as unknown as SerialPort, "Report NX USB FTDI", getKretzModel("report-lt"), {
    releaseOtherTabs: false,
    frameTimeoutMs: 45,
    listenMs: 10
  });
  return { port, record };
}

describe("Report NX USB con respuesta a 57600/1", () => {
  it("reintenta una sola vez el mismo comando y acepta la trama completa dividida", async () => {
    const { port, record } = await discover("fragmentada");
    assert.equal(port.probes, 2);
    assert.equal(record.verdict, "datos");
    assert.deepEqual(record.responder, { link: { baudRate: 57600, stopBits: 1 }, deviceType: "C", equipmentId: "01" });
    const first = record.exchanges.find((e) => e.rx === "07");
    const retry = record.exchanges.find((e) => e.step === step);
    assert.ok(first && retry && retry.kretz?.checksumOk);
    assert.equal(retry.tx, first.tx);
    assert.equal(retry.link, first.link);
    assert.ok(retry.primerByteMs !== undefined && retry.primerByteMs < retry.ms);
    assert.equal(supportExchanges(record).con_datos.find((e) => e.paso === step)?.resultado, "respuesta válida");
  });

  it("si solo vuelve 07, lo informa y no confirma la conexión", async () => {
    const { port, record } = await discover("solo inicio");
    const diag = supportExchanges(record);
    assert.equal(port.probes, 2);
    assert.equal(record.verdict, "bytes");
    assert.equal(record.responder, null);
    assert.equal(diag.con_datos.find((e) => e.paso === step)?.resultado, "respuesta incompleta");
  });

  it("si no llega nada, no agrega el reintento especial ni confirma la conexión", async () => {
    const { port, record } = await discover("silencio");
    assert.equal(port.probes, 1);
    assert.equal(record.verdict, "nada");
    assert.equal(record.responder, null);
    assert.ok(!record.exchanges.some((e) => e.step === step));
    assert.ok(Object.keys(supportExchanges(record).sin_respuesta).some((key) => key.startsWith("57600")));
  });
});
