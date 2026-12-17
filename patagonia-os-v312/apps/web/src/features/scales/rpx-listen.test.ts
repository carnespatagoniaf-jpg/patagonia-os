import assert from "node:assert/strict";
import { test } from "node:test";
import { answeredCount, isAllowedProbe, listenAll, listenFramings, listenProbes, type ListenPort } from "./rpx-listen";

/** Puerto falso: contesta "AB" solo a 4800 7E1 cuando recibe ENQ, y registra todo lo que se le manda. */
function fakePort() {
  let cfg = "";
  const sent: number[][] = [];
  let push: ((b: Uint8Array) => void) | null = null;
  const port: ListenPort = {
    readable: null,
    writable: null,
    async open(o) {
      cfg = `${o.baudRate} ${o.dataBits}${o.parity[0]}${o.stopBits}`;
      let ctrl: ReadableStreamDefaultController<Uint8Array>;
      port.readable = new ReadableStream<Uint8Array>({ start: (c) => { ctrl = c; } });
      push = (b) => ctrl.enqueue(b);
      port.writable = new WritableStream<Uint8Array>({
        write(chunk) {
          sent.push([...chunk]);
          if (cfg === "4800 7e1" && chunk.length === 1 && chunk[0] === 0x05) push?.(new Uint8Array([0x41, 0x42]));
        }
      });
    },
    async close() {
      port.readable = null;
      port.writable = null;
    }
  };
  return { port, sent };
}

test("barrido: guarda la respuesta en la combinación que contesta y nada en las otras", async () => {
  const { port, sent } = fakePort();
  const framings = listenFramings().filter((f) => f.baudRate === 4800 || f.baudRate === 9600);
  const results = await listenAll(port, () => {}, framings);
  assert.equal(results.length, framings.length);
  const hit = results.find((r) => r.framing === "4800 7E1")!;
  assert.equal(hit.answers.find((a) => a.probe === "ENQ")!.hex, "41 42");
  assert.equal(answeredCount(results), 1);
  // Solo salieron los pedidos de consulta permitidos.
  for (const s of sent) assert.ok(isAllowedProbe(new Uint8Array(s)));
});

test("solo consultas: ningún comando de alta, baja o borrado está permitido", () => {
  assert.equal(listenProbes().length, 5);
  assert.equal(isAllowedProbe(new TextEncoder().encode("2005")), false);
  assert.equal(isAllowedProbe(new Uint8Array([0x02, 0x43, 0x30, 0x31, 0x33, 0x30, 0x30, 0x35])), false);
});
