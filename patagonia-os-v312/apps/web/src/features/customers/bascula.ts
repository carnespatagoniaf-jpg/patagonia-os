import { describeRawFrame } from "../sale/scale-weight-parser";
import { parsePlatformText, type PlatformReading } from "./bascula-parser";

// Báscula (balanza de plataforma) por cable para la venta a cuenta corriente (Clientes). Web Serial (Chrome/Edge).
// Es un aparato aparte de la balanza de Mostrador: tiene su propio puerto y su configuración en esta PC
// (localStorage). Se abre para cada pesada y se cierra enseguida, así no le traba el puerto a otro programa.

const CONFIG_KEY = "patagonia-bascula-config";

export type BasculaRequest = "" | "P" | "W" | "ENQ" | "S";

export interface BasculaConfig {
  baudRate: number;
  dataBits: 7 | 8;
  parity: "none" | "even" | "odd";
  stopBits: 1 | 2;
  /** Qué se le manda para pedir el peso. Vacío = el indicador transmite solo (modo continuo). */
  request: BasculaRequest;
  /** Para reconocer el adaptador USB la próxima vez (no hay con un COM de la placa madre). */
  usbVendorId?: number;
  usbProductId?: number;
}

export const DEFAULT_BASCULA: BasculaConfig = { baudRate: 9600, dataBits: 8, parity: "none", stopBits: 1, request: "" };

const REQUEST_BYTES: Record<Exclude<BasculaRequest, "">, number[]> = {
  P: [0x50, 0x0d],
  W: [0x57, 0x0d],
  S: [0x53, 0x0d],
  ENQ: [0x05]
};

export function isBasculaSupported(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

export function getBasculaConfig(): BasculaConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    return raw ? { ...DEFAULT_BASCULA, ...(JSON.parse(raw) as Partial<BasculaConfig>) } : null;
  } catch {
    return null;
  }
}

export function saveBasculaConfig(config: BasculaConfig | null): void {
  try {
    if (config) localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    else localStorage.removeItem(CONFIG_KEY);
  } catch {
    // localStorage bloqueado: solo no se recuerda.
  }
}

let cachedPort: SerialPort | null = null;

/** Desde un click: el navegador pide elegir el puerto. Guarda cuál es para reconocerlo después. */
export async function connectBascula(config: BasculaConfig): Promise<BasculaConfig> {
  if (!isBasculaSupported()) throw new Error("Este navegador no se conecta por cable. Usá Chrome o Edge.");
  const port = await navigator.serial.requestPort();
  cachedPort = port;
  const info = port.getInfo();
  const next: BasculaConfig = { ...config, usbVendorId: info.usbVendorId, usbProductId: info.usbProductId };
  saveBasculaConfig(next);
  return next;
}

async function findPort(config: BasculaConfig): Promise<SerialPort> {
  if (cachedPort) return cachedPort;
  const ports = await navigator.serial.getPorts();
  const byUsb = config.usbVendorId !== undefined
    ? ports.filter((p) => p.getInfo().usbVendorId === config.usbVendorId && p.getInfo().usbProductId === config.usbProductId)
    : [];
  if (byUsb.length === 1) return (cachedPort = byUsb[0]);
  if (ports.length === 1) return (cachedPort = ports[0]);
  throw new Error("No encuentro la báscula: tocá “Conectar báscula” y elegí su cable.");
}

if (isBasculaSupported()) {
  navigator.serial.addEventListener("disconnect", (event) => {
    if (event.target === cachedPort) cachedPort = null;
  });
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export interface BasculaResult {
  reading: PlatformReading | null;
  /** Lo que llegó por el cable, legible (para la prueba de conexión). */
  raw: string;
}

/** Abre, (pide el peso), escucha un rato y cierra. Si el indicador dice "moviéndose", espera hasta ~3 s a que se quede quieto. */
export async function readBascula(config: BasculaConfig, timeoutMs = 3000): Promise<BasculaResult> {
  if (!isBasculaSupported()) throw new Error("Este navegador no se conecta por cable. Usá Chrome o Edge.");
  const port = await findPort(config);
  if (port.readable || port.writable) {
    throw new Error("El cable de la báscula lo está usando otra parte del sistema u otro programa. Cerralo y probá de nuevo.");
  }
  try {
    await port.open({ baudRate: config.baudRate, dataBits: config.dataBits, parity: config.parity, stopBits: config.stopBits });
  } catch {
    cachedPort = null;
    throw new Error("No se pudo abrir el cable de la báscula (¿lo tiene abierto otro programa o se desenchufó?).");
  }
  const reader = port.readable!.getReader();
  let text = "";
  let last: PlatformReading | null = null;
  try {
    // Lo viejo del buffer no sirve: se descarta lo que llegue en los primeros 150 ms.
    const drainUntil = Date.now() + 150;
    while (Date.now() < drainUntil) {
      const r = await Promise.race([reader.read(), sleep(60).then(() => null)]);
      if (!r || r.done) break;
    }
    const until = Date.now() + timeoutMs;
    let lastAsk = 0;
    while (Date.now() < until) {
      if (config.request && Date.now() - lastAsk > 500) {
        const writer = port.writable!.getWriter();
        try {
          await writer.write(new Uint8Array(REQUEST_BYTES[config.request]));
        } finally {
          writer.releaseLock();
        }
        lastAsk = Date.now();
      }
      const r = await Promise.race([reader.read(), sleep(250).then(() => null)]);
      if (r?.done) break;
      if (r?.value) text = (text + Array.from(r.value, (b) => String.fromCharCode(b)).join("")).slice(-2000);
      const reading = parsePlatformText(text);
      if (reading) {
        last = reading;
        if (reading.stable !== false) break;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ya cerrado
    }
    reader.releaseLock();
    try {
      await port.close();
    } catch {
      // ya cerrado
    }
  }
  return { reading: last, raw: describeRawFrame(text.slice(-200)) };
}

/** Para la venta: el peso o un error claro. */
export async function readBasculaWeight(config: BasculaConfig): Promise<number> {
  const { reading, raw } = await readBascula(config);
  if (!reading) {
    throw new Error(
      raw
        ? "La báscula mandó algo que no entiendo. Probá otra velocidad en la configuración de la báscula."
        : "La báscula no mandó nada. Revisá el cable, que esté prendida y la velocidad (casi siempre 9600)."
    );
  }
  if (reading.stable === false) throw new Error("La báscula todavía se está moviendo. Esperá que se quede quieta y volvé a pesar.");
  if (reading.weightKg <= 0) throw new Error("La báscula marca 0: subí la mercadería y volvé a pesar.");
  return reading.weightKg;
}
