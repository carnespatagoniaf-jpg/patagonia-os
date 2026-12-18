import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collect, runKretzDiscovery } from "./discovery";
import { kretzChecksum } from "./kretz-frame";
import { getKretzModel } from "./models";

const framing = () => Object.assign(new Error("Framing error"), { name: "FramingError" });

/**
 * Report por adaptador USB a serie con ruido en el cable, como la ve Chrome: un error de línea (FramingError)
 * rompe la lectura en curso y el puerto queda abierto con un `readable` nuevo.
 * `noisyReplies` = cuántas respuestas de la balanza llegan rotas antes de llegar bien (Infinity = siempre).
 */
class NoisyReport {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  opens = 0;
  constructor(private equipment: string, private baud: number, public noisyReplies: number) {}
  getInfo() {
    return { usbVendorId: 0x0403, usbProductId: 0x6001 };
  }
  private newReadable() {
    this.readable = new ReadableStream<Uint8Array>({ start: (c) => { this.controller = c; } });
  }
  async open(options: SerialOptions) {
    this.opens++;
    if (this.readable) throw Object.assign(new Error("The port is already open."), { name: "InvalidStateError" });
    this.newReadable();
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        if (chunk[0] !== 0x02 || options.baudRate !== this.baud) return;
        if (String.fromCharCode(...chunk.slice(1, 4)) !== "C" + this.equipment) return;
        setTimeout(() => {
          try {
            if (this.noisyReplies > 0) {
              this.noisyReplies--;
              this.controller!.error(framing());
              this.newReadable(); // Chrome deja otra lectura lista: el puerto sigue abierto
              return;
            }
            const body = [0x07, ...Array.from(`C${this.equipment}0001`, (c) => c.charCodeAt(0))];
            this.controller!.enqueue(new Uint8Array([...body, ...kretzChecksum(body), 0x04]));
          } catch {
            // cerrado
          }
        }, 2);
      }
    });
  }
  async close() {
    if (this.readable?.locked || this.writable?.locked) throw Object.assign(new Error("locked"), { name: "TypeError" });
    this.readable = null;
    this.writable = null;
  }
}

describe("Report con ruido en el cable (FTDI + DB9, FRICAR 16/12)", () => {
  const report = getKretzModel("report-lt");
  const quick = { releaseOtherTabs: false, frameTimeoutMs: 15, listenMs: 20 } as const;

  it("collect anota el error de línea y sigue leyendo hasta el plazo", async () => {
    const port = new NoisyReport("01", 115200, 0);
    await port.open({ baudRate: 115200 });
    const errors: string[] = [];
    const pending = collect(port as unknown as SerialPort, 80, true, errors);
    setTimeout(() => {
      (port as unknown as { controller: ReadableStreamDefaultController<Uint8Array> }).controller.error(framing());
      (port as unknown as { newReadable: () => void }).newReadable();
      setTimeout(() => (port as unknown as { controller: ReadableStreamDefaultController<Uint8Array> }).controller.enqueue(new Uint8Array([0x41, 0x04])), 5);
    }, 5);
    const got = await pending;
    assert.deepEqual(errors, ["FramingError"]);
    assert.deepEqual(got, [0x41, 0x04]);
  });

  it("un error que no es de línea se sigue tirando", async () => {
    const port = new NoisyReport("01", 115200, 0);
    await port.open({ baudRate: 115200 });
    const pending = collect(port as unknown as SerialPort, 80, true, []);
    setTimeout(() => (port as unknown as { controller: ReadableStreamDefaultController<Uint8Array> }).controller.error(Object.assign(new Error("The device has been lost."), { name: "NetworkError" })), 5);
    await assert.rejects(pending, /device has been lost/);
  });

  it("balanza 07 cuya primera respuesta llega rota: igual se encuentra (antes cortaba la búsqueda y decía 'ni un byte')", async () => {
    const port = new NoisyReport("07", 115200, 1);
    const record = await runKretzDiscovery(port as unknown as SerialPort, "adaptador USB a serie FTDI (0403:6001)", report, quick);
    assert.equal(record.verdict, "datos");
    assert.deepEqual(record.responder, { link: { baudRate: 115200, stopBits: 1 }, deviceType: "C", equipmentId: "07" });
    assert.ok(record.exchanges.some((e) => e.lineErrors?.includes("FramingError")), "el ruido queda en el reporte");
  });

  it("si siempre llega rota, el veredicto es 'llegó algo' (no 'ni un byte') y queda anotado el ruido", async () => {
    const port = new NoisyReport("07", 115200, Infinity);
    const record = await runKretzDiscovery(port as unknown as SerialPort, "adaptador USB a serie FTDI (0403:6001)", report, quick);
    assert.equal(record.verdict, "bytes");
    assert.equal(record.anyBytes, true);
    assert.ok(record.stages?.find((s) => s.id === "recibir")?.detail.includes("ruido"));
  });
});
