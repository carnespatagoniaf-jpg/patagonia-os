import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { installFakeLocalStorage } from "../scales/test-fake-storage";

/** Puerto serie simulado: a cada envío contesta la próxima respuesta de la lista (la última se repite). */
class FakePort {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  writes = 0;
  replies: Uint8Array[] = [];
  /** El módulo se queda con el primer puerto que encuentra: se usa uno solo y se le cambian las respuestas. */
  answer(replies: Uint8Array[]) {
    this.replies = replies;
    this.writes = 0;
  }
  async open() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    this.readable = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
    this.writable = new WritableStream<Uint8Array>({
      write: () => {
        const reply = this.replies[Math.min(this.writes, this.replies.length - 1)];
        this.writes++;
        controller.enqueue(reply);
      }
    });
  }
  async close() {
    this.readable = null;
    this.writable = null;
  }
}

installFakeLocalStorage();
const port = new FakePort();
const paired: FakePort[] = [port];
const serial = Object.assign(new EventTarget(), { getPorts: async () => paired });
Object.defineProperty(globalThis, "navigator", { value: { serial }, configurable: true });

const GARBAGE = new Uint8Array([0x41, 0x7f, 0x04]); // lo que manda a veces la Report de FRICAR a 115200
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

/** Respuesta 5005 con el PLU 5 "bola lomo" a $18.990 (campos con los anchos reales del 2005). */
function pluReply(plu: string): Uint8Array {
  const fields = [plu, "001", "001", "bola lomo".padEnd(26), "".padEnd(26), "00005", "P", "0000000", "018990", "000000", "000002", "000000", "000000", "00000", "00000", "01", "0000", "0000", "0000", "0000"];
  return new Uint8Array([0x07, ...ascii("C02PL01"), ...ascii(fields.join("")), ...ascii("00"), 0x04]);
}

describe("scale-serial — leer un producto de la Report cuando llega basura", () => {
  it("si la primera lectura llega con basura, reintenta y lee bien el producto", async () => {
    const { readReportProduct } = await import("./scale-serial");
    port.answer([GARBAGE, pluReply("000005")]);
    const product = await readReportProduct("5");
    assert.equal(product?.name, "bola lomo");
    assert.equal(product?.price, 18990);
    assert.equal(port.writes, 2);
  });

  it("si dice 01 pero el número de producto viene roto, también reintenta", async () => {
    const { readReportProduct } = await import("./scale-serial");
    port.answer([pluReply("00p005"), pluReply("000005")]);
    const product = await readReportProduct("5");
    assert.equal(product?.price, 18990);
    assert.equal(port.writes, 2);
  });

  it("si llega basura las 3 veces, frena sin mandar nada (no lo toma como libre)", async () => {
    const { readReportProduct } = await import("./scale-serial");
    port.answer([GARBAGE]);
    await assert.rejects(readReportProduct("21"), /no contestó al leer el producto 21/);
    assert.equal(port.writes, 3);
  });
});
