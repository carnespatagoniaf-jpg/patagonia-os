import { buildKretzFrame, toHex } from "../inventory/kretz/kretz-frame";

/**
 * "Escuchar la balanza (Report vieja)": barrido de SOLO LECTURA para descubrir cómo habla una Kretz Report anterior a
 * la LT (RPX, con DB9). Real Darío (Don Raúl, RPX NP31P2C + adaptador CH340 directo, 02/12/2026): a 19200 8N1 la
 * balanza contesta siempre los mismos 15 bytes que no son trama Kretz, así que habla otra velocidad, otro formato de
 * byte (7 bits, paridad) u otro protocolo. Acá se prueba cada combinación y se guarda TODO lo que vuelve.
 *
 * Nunca escribe nada en la balanza: solo manda pedidos de consulta (ENQ, el test de conexión Kretz 0001, "W"/"P" de
 * pedido de peso y un Enter). Ningún comando de alta, baja, borrado ni configuración.
 */

/** Por ahora solo para Darío (Don Raúl carnes vacunas), pedido del dueño 02/12/2026. */
export const RPX_LISTEN_COMPANIES = new Set(["e24262f6-927a-4647-a7aa-c6e92e0d2d57"]);

export interface ListenFraming {
  baudRate: number;
  dataBits: 7 | 8;
  parity: "none" | "even" | "odd";
  stopBits: 1 | 2;
}

export interface ListenProbe {
  name: string;
  bytes: Uint8Array;
}

export interface ListenResult {
  framing: string;
  /** Lo que llegó sin pedir nada, al abrir. */
  idle: string;
  answers: { probe: string; hex: string }[];
  error?: string;
}

export const LISTEN_BAUDS = [1200, 2400, 4800, 9600, 19200, 38400];

export const LISTEN_FORMATS: Omit<ListenFraming, "baudRate">[] = [
  { dataBits: 8, parity: "none", stopBits: 1 },
  { dataBits: 7, parity: "even", stopBits: 1 },
  { dataBits: 8, parity: "even", stopBits: 1 },
  { dataBits: 7, parity: "odd", stopBits: 1 }
];

export function listenFramings(): ListenFraming[] {
  return LISTEN_BAUDS.flatMap((baudRate) => LISTEN_FORMATS.map((f) => ({ baudRate, ...f })));
}

const ascii = (s: string) => new TextEncoder().encode(s);

export function listenProbes(): ListenProbe[] {
  return [
    { name: "ENQ", bytes: new Uint8Array([0x05]) },
    { name: "kretz 0001 C01", bytes: buildKretzFrame("C", "01", "0001", "") },
    { name: "W", bytes: ascii("W") },
    { name: "P", bytes: ascii("P") },
    { name: "CR", bytes: new Uint8Array([0x0d]) }
  ];
}

/** Solo estos bytes pueden salir hacia la balanza: lo que arman listenProbes(). */
export function isAllowedProbe(bytes: Uint8Array): boolean {
  return listenProbes().some((p) => p.bytes.length === bytes.length && p.bytes.every((b, i) => b === bytes[i]));
}

export function framingLabel(f: ListenFraming): string {
  const p = f.parity === "none" ? "N" : f.parity === "even" ? "E" : "O";
  return `${f.baudRate} ${f.dataBits}${p}${f.stopBits}`;
}

/** Lo mínimo de un puerto serie que se usa (así se prueba con un puerto falso). */
export interface ListenPort {
  open(o: { baudRate: number; dataBits: number; parity: "none" | "even" | "odd"; stopBits: number }): Promise<void>;
  close(): Promise<void>;
  setSignals?(s: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Junta lo que llegue durante ms (sin bloquear para siempre). */
async function collect(reader: ReadableStreamDefaultReader<Uint8Array>, pending: { p: Promise<ReadableStreamReadResult<Uint8Array>> | null }, ms: number): Promise<number[]> {
  const got: number[] = [];
  const until = Date.now() + ms;
  while (Date.now() < until) {
    pending.p ??= reader.read();
    const r = await Promise.race([pending.p, sleep(Math.max(1, until - Date.now())).then(() => null)]);
    if (!r) break;
    pending.p = null;
    if (r.done) break;
    if (r.value) got.push(...r.value);
  }
  return got;
}

export async function listenOnce(port: ListenPort, f: ListenFraming, probes: ListenProbe[], waitMs = 450): Promise<ListenResult> {
  const out: ListenResult = { framing: framingLabel(f), idle: "", answers: [] };
  try {
    await port.open({ baudRate: f.baudRate, dataBits: f.dataBits, parity: f.parity, stopBits: f.stopBits });
  } catch (e) {
    out.error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return out;
  }
  const reader = port.readable!.getReader();
  const writer = port.writable!.getWriter();
  const pending: { p: Promise<ReadableStreamReadResult<Uint8Array>> | null } = { p: null };
  try {
    await port.setSignals?.({ dataTerminalReady: true, requestToSend: true }).catch(() => {});
    out.idle = toHex(await collect(reader, pending, 500));
    for (const probe of probes) {
      if (!isAllowedProbe(probe.bytes)) continue;
      await writer.write(probe.bytes);
      out.answers.push({ probe: probe.name, hex: toHex(await collect(reader, pending, waitMs)) });
    }
  } catch (e) {
    out.error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    writer.releaseLock();
    await port.close().catch(() => {});
  }
  return out;
}

export async function listenAll(port: ListenPort, onProgress: (done: number, total: number) => void, framings = listenFramings()): Promise<ListenResult[]> {
  const probes = listenProbes();
  const results: ListenResult[] = [];
  for (let i = 0; i < framings.length; i++) {
    onProgress(i, framings.length);
    results.push(await listenOnce(port, framings[i], probes));
    await sleep(150);
  }
  onProgress(framings.length, framings.length);
  return results;
}

/** Cuántas combinaciones devolvieron algo (para el texto de pantalla). */
export function answeredCount(results: ListenResult[]): number {
  return results.filter((r) => r.idle || r.answers.some((a) => a.hex)).length;
}
