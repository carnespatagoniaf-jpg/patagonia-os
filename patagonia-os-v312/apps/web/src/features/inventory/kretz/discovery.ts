import { exchangeWeightFrame, WEIGHT_PORT_OPTIONS } from "../../sale/scale-weight-protocol";
import { buildKretzFrame, describeKretzCode, parseKretzResponse, toHex, toPrintable, type KretzResponse } from "./kretz-frame";
import type { KretzModel, SerialLink } from "./models";
import { isNetPort } from "./net-port";
import { claimPort, closeQuietly, errorClassification, freshPortFor, newSession, openForSession, releasePort, type OpenAttempt, type PortSession } from "./port-session";
import { askOtherTabs, type TabAnswer } from "./serial-tabs";

/**
 * Descubrimiento SOLO DE LECTURA de una balanza Kretz ("Probar todo").
 *
 * Nunca escribe nada en la balanza: `assertReadOnly` corta cualquier comando
 * que no sea de prueba o de lectura según los grupos del documento público de
 * Kretz (0001/0002 test de conexión, 1500-1999 lectura de configuración,
 * 5000-5999 lectura de datos). Los de alta (2xxx), borrado (3xxx/4xxx) y
 * configuración (0000-1499 salvo 0001/0002) no se pueden mandar desde acá.
 *
 * Todo lo que se manda y lo que vuelve queda anotado byte por byte en el
 * registro (DiagnosticRecord), que se guarda en la PC y viaja con "Enviar a
 * soporte": con eso se identifica el protocolo sin adivinar.
 */

export function isReadOnlyCommand(command: string): boolean {
  if (!/^\d{4}$/.test(command)) return false;
  const n = Number(command);
  return n === 1 || n === 2 || (n >= 1500 && n <= 1999) || (n >= 5000 && n <= 5999);
}

export function assertReadOnly(command: string): void {
  if (!isReadOnlyCommand(command)) {
    throw new Error(`Bloqueado: el comando ${command} no es de solo lectura y el descubrimiento nunca escribe en la balanza.`);
  }
}

export interface DiagnosticExchange {
  step: string;
  link: string;
  tx: string;
  rx: string;
  rxText: string;
  ms: number;
  primerByteMs?: number;
  kretz: KretzResponse | null;
  echo: boolean;
  /** Errores de línea mientras se esperaba la respuesta (ruido en el cable o velocidad distinta). */
  lineErrors?: string[];
}

export type DiscoveryVerdict = "datos" | "peso" | "bytes" | "nada" | "puerto";

/** Etapas de la comunicación, en orden. Cada prueba dice en cuál se cortó. */
export type StageId = "dispositivo" | "abrir" | "enviar" | "recibir" | "interpretar";
export const STAGE_LABELS: Record<StageId, string> = {
  dispositivo: "Detectar el aparato (adaptador USB)",
  abrir: "Abrir la conexión (puerto)",
  enviar: "Enviar la instrucción",
  recibir: "Recibir respuesta",
  interpretar: "Entender la respuesta (protocolo Kretz)"
};
export interface Stage {
  id: StageId;
  status: "ok" | "falla" | "no_llego";
  detail: string;
}

export interface DiagnosticRecord {
  version: 1;
  model: string;
  startedAt: string;
  finishedAt: string;
  port: string;
  balanceNumber: string;
  weight: { kg: number | null; raw: string; passiveBytes: number };
  responder: { link: SerialLink; deviceType: string; equipmentId: string } | null;
  reads: { command: string; data: string; label: string; code: string | null; codeLabel: string; dataText: string }[];
  exchanges: DiagnosticExchange[];
  verdict: DiscoveryVerdict;
  anyBytes: boolean;
  /** Versión de esta prueba (para saber qué código corrió en la PC del cliente). */
  codeVersion?: string;
  /** Cada intento de abrir el puerto, con el error exacto de Windows/Chrome si falló. */
  openLog?: OpenAttempt[];
  /** Resultado por etapa: dónde se cortó. */
  stages?: Stage[];
  /** Puertos serie que este Chrome tiene autorizados (para ver si hay más de uno). */
  portsSeen?: string[];
  /** Otras pestañas de Patagonia en este Chrome que tenían un puerto abierto (y si lo soltaron). */
  otherTabs?: TabAnswer[];
}

export type { OpenAttempt };

export const DISCOVERY_VERSION = "2026-10-24";

/** Aperturas de la prueba en curso (presupuesto + registro); runKretzDiscovery y scanAllPlus arman una nueva. */
let session: PortSession = newSession();

/** Máximo de aperturas del puerto por prueba. Antes no había tope (hasta 700 en 5 minutos). */
export const DISCOVERY_OPEN_BUDGET = 14;
export const SCAN_OPEN_BUDGET = 4;

export interface DiscoveryOptions {
  /** Número de balanza (Aura: menú DATOS → n_bal). Se usa como ID de equipo. */
  balanceNumber?: string;
  frameTimeoutMs?: number;
  listenMs?: number;
  onProgress?: (text: string) => void;
  shouldStop?: () => boolean;
  /** Descripción de cada puerto autorizado (lo arma quien llama). */
  portsSeen?: string[];
  /** Pedir a otras pestañas que suelten el puerto (por defecto sí; los tests lo apagan). */
  releaseOtherTabs?: boolean;
  /** Intentos de abrir por velocidad (por defecto 4). */
  openTries?: number;
}

const linkLabel = (l: SerialLink) => `${l.baudRate} baudios, ${l.stopBits} bit(s) de stop`;

/**
 * Errores de línea de Web Serial que NO cierran el puerto: llegó señal por el cable pero con ruido o en otra
 * velocidad. Chrome corta la lectura en curso y deja un `port.readable` nuevo para seguir leyendo.
 * Antes cortaban la prueba entera y el reporte decía "la balanza no mandó ni un byte" (Report por adaptador
 * USB a serie DB9 a 115200: FRICAR 16/12 "Framing error" con la misma balanza que minutos antes no "contestó").
 */
const LINE_ERRORS = new Set(["FramingError", "ParityError", "BreakError", "BufferOverrunError"]);

export function isLineError(err: unknown): boolean {
  return err instanceof Error ? LINE_ERRORS.has(err.name) : LINE_ERRORS.has(String((err as { name?: unknown } | null)?.name ?? ""));
}

/**
 * Lee lo que llegue hasta `ms` (o hasta EOT si `untilEot`). Una sola lectura pendiente a la vez.
 * Si hay un error de línea (ruido), lo anota en `lineErrors` y sigue leyendo hasta el plazo.
 */
export async function collect(port: SerialPort, ms: number, untilEot: boolean, lineErrors?: string[], onFirstByte?: () => void): Promise<number[]> {
  const got: number[] = [];
  const deadline = Date.now() + ms;
  let reader = port.readable!.getReader();
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  const release = () => {
    try {
      reader.releaseLock();
    } catch {
      // lectura pendiente: se cancela al cerrar
    }
  };
  try {
    while (Date.now() < deadline) {
      let r: ReadableStreamReadResult<Uint8Array> | null;
      try {
        pending ??= reader.read();
        r = await Promise.race([pending, new Promise<null>((res) => setTimeout(() => res(null), Math.max(1, deadline - Date.now())))]);
        if (r !== null && !r.done && r.value?.length) {
        if (!got.length) onFirstByte?.();
        got.push(...r.value);
      }
        if (r !== null && !r.done && untilEot && got.includes(0x04)) {
          // la respuesta Kretz termina en EOT; esperar un instante por si llega algo más
          const extra = await Promise.race([reader.read(), new Promise<null>((res) => setTimeout(() => res(null), 30))]);
          if (extra && !extra.done && extra.value) got.push(...extra.value);
          break;
        }
      } catch (err) {
        if (!isLineError(err)) throw err;
        lineErrors?.push((err as Error).name);
        pending = null;
        release();
        // El puerto sigue abierto: Chrome ya dejó otra lectura lista.
        if (!port.readable) return got;
        reader = port.readable.getReader();
        continue;
      }
      if (r === null) break;
      pending = null;
      if (r.done) break;
    }
  } finally {
    release();
  }
  return got;
}

/**
 * Report con adaptador USB a serie (DB9): después de abrir se activan DTR y RTS. Hay balanzas con DB9 que no
 * transmiten si no ven esas señales, y la Report nunca las activaba (Darío, Kretz RPX NP31P2C + CH340, 26/10: 0
 * bytes). Ni la Aura ni las Report por Bluetooth (las que ya andan) pasan por acá.
 */
let assertLines = false;

/** Abre con el presupuesto de la prueba en curso (ver port-session.ts). */
async function openWithRetry(port: SerialPort, options: SerialOptions, tries = 2, waitMs = 1000): Promise<void> {
  await openForSession(port, options, session, tries, waitMs);
  if (!assertLines) return;
  try {
    await (port as SerialPort & { setSignals?: (s: { dataTerminalReady?: boolean; requestToSend?: boolean }) => Promise<void> }).setSignals?.({ dataTerminalReady: true, requestToSend: true });
  } catch {
    // el adaptador no soporta señales: se sigue igual
  }
}

async function openLink(port: SerialPort, link: SerialLink) {
  await openWithRetry(port, { baudRate: link.baudRate, dataBits: 8, stopBits: link.stopBits, parity: "none" });
}

/** Texto para la persona según el tipo de error de apertura. */
function openFailureText(err: unknown): string {
  const c = errorClassification(err) ?? session.lastError;
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return c ? `${c.explanation} (${raw})` : raw;
}

export async function sendRead(
  port: SerialPort,
  log: DiagnosticExchange[],
  step: string,
  link: SerialLink,
  deviceType: string,
  equipmentId: string,
  command: string,
  data: string,
  timeoutMs: number
): Promise<DiagnosticExchange> {
  assertReadOnly(command);
  const frame = buildKretzFrame(deviceType, equipmentId, command, data);
  const writer = port.writable!.getWriter();
  const t0 = Date.now();
  try {
    await writer.write(frame);
  } finally {
    writer.releaseLock();
  }
  const lineErrors: string[] = [];
  let primerByteMs: number | undefined;
  const rx = await collect(port, timeoutMs, true, lineErrors, () => { primerByteMs = Date.now() - t0; });
  const exchange: DiagnosticExchange = {
    step,
    link: linkLabel(link),
    tx: toHex(frame),
    rx: toHex(rx),
    rxText: toPrintable(rx),
    ms: Date.now() - t0,
    ...(primerByteMs !== undefined ? { primerByteMs } : {}),
    kretz: parseKretzResponse(rx),
    echo: rx.length >= frame.length && toHex(rx.slice(0, frame.length)) === toHex(frame),
    ...(lineErrors.length ? { lineErrors } : {})
  };
  log.push(exchange);
  return exchange;
}

/**
 * Para el reporte a soporte: cada intento en que llegó ALGO (bytes o ruido), con lo que se mandó, lo que volvió y
 * cuánto tardó, más cuántos intentos no trajeron nada en cada velocidad. Antes el reporte de "Mis balanzas" solo
 * traía el resumen y no se podía saber si una balanza contestaba tarde, con ruido o nada (real Hacienda Tolosa 18/12:
 * llegó un solo byte "07" a 57600 y no quedó registrado qué ni cuándo).
 */
export function supportExchanges(record: DiagnosticRecord, max = 25): { con_datos: Record<string, unknown>[]; sin_respuesta: Record<string, number> } {
  const withData = record.exchanges.filter((e) => e.rx || e.lineErrors?.length);
  const silent: Record<string, number> = {};
  for (const e of record.exchanges) if (!e.rx && !e.lineErrors?.length && e.tx) silent[e.link] = (silent[e.link] ?? 0) + 1;
  return {
    con_datos: withData.slice(0, max).map((e) => ({
      paso: e.step,
      velocidad: e.link,
      tx: e.tx,
      rx: e.rx.slice(0, 300),
      texto: e.rxText.slice(0, 120),
      ms: e.ms,
      ...(e.primerByteMs !== undefined ? { primer_byte_ms: e.primerByteMs } : {}),
      resultado: e.echo ? "eco" : e.kretz?.checksumOk ? "respuesta válida" : e.kretz ? "checksum inválido" : e.rx === "07" ? "respuesta incompleta" : e.lineErrors?.length ? "ruido" : "bytes no reconocidos",
      ...(e.kretz ? { kretz: `${e.kretz.deviceType}${e.kretz.equipmentId} código ${e.kretz.code}${e.kretz.checksumOk ? "" : " (checksum mal)"}` } : {}),
      ...(e.echo ? { eco: true } : {}),
      ...(e.lineErrors?.length ? { ruido: e.lineErrors } : {})
    })),
    sin_respuesta: silent
  };
}

/** Comandos de lectura que se piden cuando aparece una balanza que contesta (todos de solo lectura). */
const READS: { command: string; data: string; label: string }[] = [
  { command: "0002", data: "", label: "Test de conexión silencioso" },
  { command: "1500", data: "", label: "Datos técnicos del equipo" },
  { command: "5002", data: "05", label: "Modelo de datos de los PLU (largo de cada campo)" },
  { command: "5005", data: "000000", label: "Primer PLU guardado en la balanza" }
];

/** Espera para la Report vieja con DB9, que contesta en más de un segundo. */
export const SLOW_REPLY_MS = 2500;

export async function runKretzDiscovery(port: SerialPort, portLabel: string, model: KretzModel, options: DiscoveryOptions = {}): Promise<DiagnosticRecord> {
  const progress = options.onProgress ?? (() => {});
  const stop = options.shouldStop ?? (() => false);
  let timeout = options.frameTimeoutMs ?? 500;
  const tries = options.openTries ?? 2;
  // Solo Report (no Aura) con un adaptador USB a serie de los conocidos (CH340, PL2303, FTDI, CP210x).
  const vendor = (port.getInfo?.() ?? {}).usbVendorId;
  assertLines = model.id !== "aura" && vendor !== undefined && [0x1a86, 0x067b, 0x0403, 0x10c4].includes(vendor);
  const balanceNumber = (options.balanceNumber ?? "").replace(/\D/g, "").slice(-2) || "1";
  const id = balanceNumber.padStart(2, "0");
  const stages: Record<StageId, Stage> = {
    dispositivo: { id: "dispositivo", status: "no_llego", detail: "" },
    abrir: { id: "abrir", status: "no_llego", detail: "" },
    enviar: { id: "enviar", status: "no_llego", detail: "" },
    recibir: { id: "recibir", status: "no_llego", detail: "" },
    interpretar: { id: "interpretar", status: "no_llego", detail: "" }
  };
  const record: DiagnosticRecord = {
    version: 1,
    model: model.id,
    startedAt: new Date().toISOString(),
    finishedAt: "",
    port: portLabel,
    balanceNumber,
    weight: { kg: null, raw: "", passiveBytes: 0 },
    responder: null,
    reads: [],
    exchanges: [],
    verdict: "nada",
    anyBytes: false,
    codeVersion: DISCOVERY_VERSION,
    openLog: [],
    portsSeen: options.portsSeen ?? [],
    otherTabs: []
  };
  const finishStages = () => {
    record.stages = (Object.keys(STAGE_LABELS) as StageId[]).map((k) => stages[k]);
  };

  // Una sola prueba por puerto a la vez: otra en curso NO vuelve a abrir el puerto
  // (ni lo cierra al terminar, porque lo está usando la primera).
  if (!claimPort(port)) {
    stages.dispositivo = { id: "dispositivo", status: "ok", detail: `puerto elegido: ${portLabel}` };
    stages.abrir = { id: "abrir", status: "falla", detail: "ya hay una prueba en curso con esta balanza en esta pestaña: no se abre el puerto dos veces" };
    record.verdict = "puerto";
    finishStages();
    record.finishedAt = new Date().toISOString();
    return record;
  }
  const claimed = port;
  session = newSession(DISCOVERY_OPEN_BUDGET, record.openLog);

  // Lleva la cuenta de qué etapas se alcanzaron en cada intercambio.
  const noteExchange = (ex: DiagnosticExchange) => {
    stages.enviar = { id: "enviar", status: "ok", detail: `se mandaron instrucciones (última: ${ex.tx})` };
    if (ex.rx && !ex.echo) {
      record.anyBytes = true;
      stages.recibir = { id: "recibir", status: "ok", detail: `llegaron bytes (${ex.link}): ${ex.rx.slice(0, 60)}` };
    } else if (ex.lineErrors?.length && stages.recibir.status !== "ok") {
      // Llegó señal, pero con ruido: no es "ni un byte". Apunta al cable o a la velocidad, no a la balanza apagada.
      record.anyBytes = true;
      stages.recibir = { id: "recibir", status: "ok", detail: `llegó señal con ruido (${ex.link}): ${[...new Set(ex.lineErrors)].join(", ")}` };
    }
    if (ex.kretz) {
      stages.interpretar = {
        id: "interpretar",
        status: ex.kretz.checksumOk ? "ok" : "falla",
        detail: ex.kretz.checksumOk ? `respuesta Kretz válida: equipo "${ex.kretz.deviceType}${ex.kretz.equipmentId}", código ${ex.kretz.code}` : "llegó una respuesta con forma Kretz pero el checksum no cierra"
      };
    }
  };

  try {
    // Etapa 1: el aparato. Quien llama ya eligió el puerto; acá queda anotado qué ve Chrome.
    // Si el adaptador se desenchufó y volvió, el objeto viejo ya no sirve: se toma el nuevo.
    const fresh = await freshPortFor(port);
    const replaced = fresh !== port;
    port = fresh;
    stages.dispositivo = {
      id: "dispositivo",
      status: "ok",
      detail: `puerto elegido: ${portLabel}${replaced ? " (se había reconectado: se usó el puerto nuevo)" : ""}. Autorizados en este Chrome: ${record.portsSeen!.length ? record.portsSeen!.join(" | ") : "?"}`
    };

    // Otras pestañas de Patagonia que tengan el puerto tomado: pedirles que lo suelten.
    if (options.releaseOtherTabs !== false) {
      progress("Pidiendo a otras pestañas de Patagonia que suelten la balanza…");
      record.otherTabs = await askOtherTabs("release");
    }

    // Etapa 2: abrir la conexión con la configuración más probable del modelo.
    const primary = model.links[0];
    progress(`Abriendo la conexión (${linkLabel(primary)})…`);
    try {
      await openWithRetry(port, { baudRate: primary.baudRate, dataBits: 8, stopBits: primary.stopBits, parity: "none" }, tries);
      stages.abrir = { id: "abrir", status: "ok", detail: `abrió en ${linkLabel(primary)}` };
    } catch (err) {
      const msg = openFailureText(err);
      const kind = errorClassification(err)?.kind;
      // ¿Abre en alguna otra velocidad? Distingue "puerto tomado del todo" de "adaptador trabado en una velocidad".
      // Solo tiene sentido si Windows lo rechazó (desconectado o sin permiso: no abre en ninguna).
      let opensElsewhere = "";
      for (const link of kind === "windows_rechazo" ? model.links.slice(1, 3) : []) {
        try {
          await openWithRetry(port, { baudRate: link.baudRate, dataBits: 8, stopBits: link.stopBits, parity: "none" }, 1, 200);
          opensElsewhere = linkLabel(link);
          await closeQuietly(port);
          break;
        } catch {
          // sigue
        }
      }
      stages.abrir = {
        id: "abrir",
        status: "falla",
        detail:
          kind !== "windows_rechazo"
            ? `no se pudo abrir el puerto: ${msg}`
            : opensElsewhere
              ? `Windows no deja abrir en ${linkLabel(primary)}, pero sí en ${opensElsewhere}: el adaptador USB quedó trabado. ${msg}`
              : `Windows no deja abrir el puerto en ninguna velocidad: ${msg}.`
      };
      record.verdict = "puerto";
      return record;
    }

    // Etapas 3-5 con la combinación más probable (para la Aura: "H", 9600, 2 bits de stop, ya comprobada con una Aura real).
    progress(`Probando la balanza (equipo "${model.deviceTypes[0]}${id}")…`);
    let first = await sendRead(port, record.exchanges, "test de conexión", primary, model.deviceTypes[0], id, "0001", "", timeout);
    noteExchange(first);
    if (!first.kretz) {
      first = await sendRead(port, record.exchanges, "test de conexión (reintento)", primary, model.deviceTypes[0], id, "0001", "", timeout);
      noteExchange(first);
    }
    if (first.kretz) {
      record.responder = { link: primary, deviceType: first.kretz.deviceType || model.deviceTypes[0], equipmentId: first.kretz.equipmentId || id };
    }

    // Report por USB (NX con su USB = chip FTDI, o adaptador USB a serie) a su velocidad de siempre, esperando más:
    // la de Hacienda Tolosa (18/12) conectó una vez a las 12:12 y en los otros 15 intentos "no mandó ni un byte" con la
    // espera de 500 ms; FRICAR igual (nada 17:58 y 18:21, conectada 18:26). Si contesta tarde, se la ve acá.
    if (!record.responder && assertLines && model.id === "report-lt") {
      progress(`Probando la balanza otra vez, esperando más la respuesta (${linkLabel(primary)})…`);
      try {
        const ex = await sendRead(port, record.exchanges, "test de conexión (espera larga)", primary, model.deviceTypes[0], id, "0001", "", SLOW_REPLY_MS);
        noteExchange(ex);
        if (ex.kretz) {
          record.responder = { link: primary, deviceType: ex.kretz.deviceType || model.deviceTypes[0], equipmentId: ex.kretz.equipmentId || id };
          timeout = Math.max(timeout, SLOW_REPLY_MS);
        }
      } catch {
        // sigue con el resto de las pruebas
      }
    }

    // Report vieja con DB9 (RPX) por adaptador USB a serie: habla a 9600 / 1 bit de stop y contesta despacio (más de
    // 900 ms; real Darío, Don Raúl, RPX NP31P2C 02/12/2026: TX 0001 → RX 07 43 30 31 30 30 30 31 36 3c 04 a los
    // ~1,1 s). Con la espera de 500 ms del resto de las pruebas nunca se la veía. Se prueba eso primero, con espera larga.
    if (!record.responder && assertLines && model.id === "report-lt" && !(primary.baudRate === 9600 && primary.stopBits === 1)) {
      const slow: SerialLink = { baudRate: 9600, stopBits: 1 };
      progress(`Probando Report anterior con DB9 (${linkLabel(slow)}, respuesta lenta)…`);
      try {
        await closeQuietly(port);
        await openLink(port, slow);
        for (let t = 0; t < 2 && !record.responder; t++) {
          const ex = await sendRead(port, record.exchanges, "test de conexión (Report vieja, espera larga)", slow, "C", id, "0001", "", SLOW_REPLY_MS);
          noteExchange(ex);
          if (ex.kretz) {
            record.responder = { link: slow, deviceType: ex.kretz.deviceType || "C", equipmentId: ex.kretz.equipmentId || id };
            timeout = Math.max(timeout, SLOW_REPLY_MS);
          }
        }
        // Cerrado: más abajo se vuelve a abrir en la velocidad de la que contestó.
        if (record.responder) await closeQuietly(port);
      } catch {
        // sigue con el resto de las pruebas
      }
      // Si no contestó queda cerrado: las pruebas de abajo abren el puerto cada una (no gasta otra apertura).
      if (!record.responder) await closeQuietly(port);
    }

    // Por cable de red no hay velocidad, bits de stop ni "modo peso" (eso es del cable serie): solo se buscan la letra
    // y el número de equipo. Antes una balanza por red que no contestaba tardaba minutos probando velocidades.
    const net = isNetPort(port);

    // Si no contestó: modo peso (prueba el cable) y el resto de las combinaciones.
    if (!record.responder) {
      if (!net) progress("No contestó en modo Datos. Probando si manda el peso…");
      if (!net) try {
        await openWithRetry(port, WEIGHT_PORT_OPTIONS, tries);
        const passive = await collect(port, options.listenMs ?? 1200, false);
        const exchange = await exchangeWeightFrame(port);
        record.weight = { kg: exchange.frame?.weightKg ?? null, raw: toPrintable(passive) + exchange.raw, passiveBytes: passive.length };
        if (passive.length > 0 || exchange.raw.length > 0) {
          record.anyBytes = true;
          stages.recibir = { id: "recibir", status: "ok", detail: `en modo peso llegaron bytes: ${JSON.stringify(record.weight.raw.slice(0, 60))}` };
        }
        if (record.weight.kg !== null) {
          stages.interpretar = { id: "interpretar", status: "ok", detail: `peso leído: ${record.weight.kg} kg (la balanza está en modo peso, no en Datos)` };
          record.verdict = "peso";
          return record;
        }
      } catch (err) {
        record.weight.raw = `error: ${err instanceof Error ? err.message : String(err)}`;
      }
      await closeQuietly(port);

      const attempts: { link: SerialLink; letter: string; id: string }[] = [];
      for (const link of net ? [] : model.links.slice(1)) attempts.push({ link, letter: model.deviceTypes[0], id });
      for (const link of net ? [primary] : model.links.slice(0, 2)) {
        for (const letter of model.deviceTypes.slice(1)) attempts.push({ link, letter, id });
      }
      if (id !== "00") attempts.push({ link: primary, letter: model.deviceTypes[0], id: "00" });

      let openKey = "";
      const deadLinks = new Set<string>();
      let retriedPartialReport = false;
      for (let i = 0; i < attempts.length && !stop(); i++) {
        const a = attempts[i];
        const key = `${a.link.baudRate}/${a.link.stopBits}`;
        if (deadLinks.has(key)) continue; // no insistir con una velocidad que no abre
        progress(`Probando otras combinaciones ${i + 1}/${attempts.length}: ${linkLabel(a.link)}, equipo "${a.letter}${a.id}"…`);
        if (key !== openKey) {
          try {
            await openWithRetry(port, { baudRate: a.link.baudRate, dataBits: 8, stopBits: a.link.stopBits, parity: "none" }, 1, 200);
            openKey = key;
          } catch {
            deadLinks.add(key);
            openKey = "";
            continue;
          }
        }
        try {
          const ex = await sendRead(port, record.exchanges, "test de conexión", a.link, a.letter, a.id, "0001", "", timeout);
          noteExchange(ex);
          if (ex.kretz) {
            record.responder = { link: a.link, deviceType: ex.kretz.deviceType || a.letter, equipmentId: ex.kretz.equipmentId || a.id };
            break;
          }
          // Report USB de Joana: a 57600/1 llegó solo el inicio de la trama. Repetir una vez las mismas condiciones.
          if (!net && assertLines && model.id === "report-lt" && a.link.baudRate === 57600 && a.link.stopBits === 1 && ex.rx === "07" && !retriedPartialReport && !stop()) {
            retriedPartialReport = true;
            progress(`Repitiendo la conexión con espera larga (${linkLabel(a.link)})…`);
            const retry = await sendRead(port, record.exchanges, "test de conexión (Report USB, respuesta incompleta)", a.link, a.letter, a.id, "0001", "", SLOW_REPLY_MS);
            noteExchange(retry);
            if (retry.kretz?.checksumOk && !retry.echo) {
              record.responder = { link: a.link, deviceType: retry.kretz.deviceType || a.letter, equipmentId: retry.kretz.equipmentId || a.id };
              break;
            }
          }
        } catch {
          openKey = "";
          await closeQuietly(port);
        }
      }

      // Report LT / NX: la balanza contesta solo a SU número de equipo (01 a 99; el documento
      // "Multiprotocolo Report Nx" usa 01 y 09 de ejemplo) y "Mis balanzas" pregunta siempre por el 01.
      // Si no apareció, se busca el número con la letra "C" en la velocidad del modelo y en 9600/1.
      // Caso real: Report NX de Don Raúl (24/10), que no contestó a 01 ni 00 en ninguna velocidad.
      if (!record.responder && model.id === "report-lt") {
        const idLinks = net ? [primary] : [primary, ...model.links.filter((l) => l.baudRate === 9600 && l.stopBits === 1 && !(l.baudRate === primary.baudRate && l.stopBits === primary.stopBits))];
        await closeQuietly(port);
        openKey = "";
        search: for (const link of idLinks) {
          if (stop()) break;
          try {
            await openWithRetry(port, { baudRate: link.baudRate, dataBits: 8, stopBits: link.stopBits, parity: "none" }, 1, 200);
          } catch {
            continue;
          }
          for (let n = 1; n <= 99 && !stop(); n++) {
            const candidate = String(n).padStart(2, "0");
            if (candidate === id) continue;
            progress(`Buscando el número de tu balanza (${linkLabel(link)}): n.º ${candidate}…`);
            // Los intentos sin respuesta no se guardan uno por uno (serían casi 200 renglones en el reporte).
            const silent: DiagnosticExchange[] = [];
            try {
              let ex = await sendRead(port, silent, "test de conexión (buscando el número de balanza)", link, "C", candidate, "0001", "", Math.min(timeout, 200));
              // Ruido en el cable justo en este número: puede ser la respuesta de la balanza que llegó rota. Se repite
              // una vez, con más tiempo, antes de pasar al siguiente (antes el ruido cortaba toda la búsqueda).
              if (!ex.kretz && ex.lineErrors?.length) {
                record.exchanges.push(ex);
                noteExchange(ex);
                ex = await sendRead(port, silent, "test de conexión (repetido por ruido en el cable)", link, "C", candidate, "0001", "", Math.max(timeout, 500));
              }
              if (ex.rx || ex.lineErrors?.length) {
                record.exchanges.push(ex);
                noteExchange(ex);
              }
              if (ex.kretz) {
                record.responder = { link, deviceType: ex.kretz.deviceType || "C", equipmentId: ex.kretz.equipmentId || candidate };
                break search;
              }
            } catch (err) {
              record.exchanges.push({ step: `buscando el número de balanza (n.º ${candidate})`, link: linkLabel(link), tx: "", rx: "", rxText: `se cortó la búsqueda en esta velocidad: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`, ms: 0, kretz: null, echo: false });
              await closeQuietly(port);
              continue search;
            }
          }
          await closeQuietly(port);
        }
        if (!record.responder) {
          record.exchanges.push({ step: "buscando el número de balanza", link: idLinks.map(linkLabel).join(" y "), tx: "0001 a los equipos C01–C99", rx: "", rxText: "sin respuesta de ningún número", ms: 0, kretz: null, echo: false });
        }
      }
    }

    if (!record.responder) {
      if (stages.recibir.status === "no_llego") stages.recibir = { id: "recibir", status: "falla", detail: "la balanza no mandó ni un byte en ninguna prueba" };
      else if (stages.interpretar.status === "no_llego") stages.interpretar = { id: "interpretar", status: "falla", detail: "llegaron bytes pero no con el formato Kretz" };
      record.verdict = record.anyBytes ? "bytes" : "nada";
      return record;
    }

    // Contestó: lecturas de solo lectura para identificar el protocolo (todas pasan por assertReadOnly).
    const r = record.responder;
    if (r.link.baudRate !== primary.baudRate || r.link.stopBits !== primary.stopBits) await openLink(port, r.link);
    for (const read of READS) {
      if (stop()) break;
      progress(`La balanza contestó. Leyendo: ${read.label}…`);
      try {
        const ex = await sendRead(port, record.exchanges, read.label, r.link, a2(r.deviceType), r.equipmentId, read.command, read.data, Math.max(timeout, 1500));
        noteExchange(ex);
        record.reads.push({
          command: read.command,
          data: read.data,
          label: read.label,
          code: ex.kretz?.code ?? null,
          codeLabel: describeKretzCode(ex.kretz?.code ?? null),
          dataText: ex.kretz?.data ?? ex.rxText
        });
      } catch (err) {
        record.reads.push({ command: read.command, data: read.data, label: read.label, code: null, codeLabel: `error: ${err instanceof Error ? err.message : String(err)}`, dataText: "" });
      }
    }
    record.verdict = "datos";
    return record;
  } catch (err) {
    // Error inesperado (ej. el cable/adaptador falla al escribir): el registro
    // igual se devuelve, para que llegue a soporte con la etapa y el error exacto.
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const at: StageId = stages.enviar.status !== "ok" ? "enviar" : stages.recibir.status !== "ok" ? "recibir" : "interpretar";
    stages[at] = { id: at, status: "falla", detail: `error inesperado: ${msg}` };
    record.verdict = record.anyBytes ? "bytes" : "nada";
    return record;
  } finally {
    finishStages();
    await closeQuietly(port);
    releasePort(claimed);
    record.finishedAt = new Date().toISOString();
  }
}

const a2 = (letter: string) => letter.slice(0, 1) || "C";

/* ------------------------------ leer todos los PLU (solo lectura) ------------------------------ */

export interface KretzResponder {
  link: SerialLink;
  deviceType: string;
  equipmentId: string;
}

export interface PluScan {
  model: string;
  startedAt: string;
  finishedAt: string;
  responder: KretzResponder;
  /** Cada registro tal cual vino en los datos de la respuesta 5005. */
  records: { plu: number; data: string }[];
  stoppedBy: "fin" | "limite" | "cancelado" | "error";
  /** Código de la última respuesta (el que cortó la lectura, si fue "fin"). */
  lastCode: string | null;
  lastDetail: string;
  /** Los primeros intercambios, byte por byte, para soporte. */
  sample: DiagnosticExchange[];
  codeVersion?: string;
  openLog?: OpenAttempt[];
}

/**
 * Lee todos los PLU con 5005 (devuelve el siguiente mayor al argumento: se
 * pide 0, después el último leído, y así). Solo lectura: pasa por assertReadOnly.
 * Sirve para comprobar el formato contra lo que imprime la balanza y como
 * copia de seguridad antes de que alguna vez se escriba algo.
 */
export async function scanAllPlus(
  port: SerialPort,
  responder: KretzResponder,
  modelId: string,
  options: { max?: number; timeoutMs?: number; onProgress?: (text: string) => void; shouldStop?: () => boolean } = {}
): Promise<PluScan> {
  const max = options.max ?? 10000;
  const timeout = options.timeoutMs ?? SLOW_REPLY_MS;
  const log: DiagnosticExchange[] = [];
  const scan: PluScan = {
    model: modelId,
    startedAt: new Date().toISOString(),
    finishedAt: "",
    responder,
    records: [],
    stoppedBy: "fin",
    lastCode: null,
    lastDetail: "",
    sample: [],
    codeVersion: DISCOVERY_VERSION,
    openLog: []
  };
  if (!claimPort(port)) {
    scan.stoppedBy = "error";
    scan.lastDetail = "ya hay una prueba en curso con esta balanza en esta pestaña";
    scan.finishedAt = new Date().toISOString();
    return scan;
  }
  const claimed = port;
  session = newSession(SCAN_OPEN_BUDGET, scan.openLog);
  try {
    port = await freshPortFor(port);
    try {
      await openLink(port, responder.link);
    } catch (err) {
      scan.stoppedBy = "error";
      scan.lastDetail = `no se pudo abrir el puerto: ${openFailureText(err)}`;
      return scan;
    }
    // Primero el test de conexión, como en "Probar todo" (con la Aura real, la
    // lectura que vino después del 0001 contestó; una lectura sola, más tarde, no:
    // 2026-10-01). Si ni el 0001 contesta, el problema es el estado de la balanza.
    let hello = await sendRead(port, log, "test de conexión", responder.link, responder.deviceType, responder.equipmentId, "0001", "", timeout);
    if (!hello.kretz) hello = await sendRead(port, log, "test de conexión (reintento)", responder.link, responder.deviceType, responder.equipmentId, "0001", "", timeout);
    if (!hello.kretz) {
      scan.stoppedBy = "error";
      scan.lastCode = null;
      scan.lastDetail =
        "la balanza no contestó ni el test de conexión. Fijate que esté prendida, en la pantalla de venta (no dentro del menú), y en modo Datos (menú → COMUNI → MODO = dAtOS). Tocá una tecla para despertarla y probá de nuevo";
      return scan;
    }
    Object.assign(scan, await readPluList(port, responder, log, { max, timeoutMs: timeout, onProgress: options.onProgress, shouldStop: options.shouldStop }));
  } catch (err) {
    scan.stoppedBy = "error";
    scan.lastDetail = err instanceof Error ? err.message : String(err);
  } finally {
    await closeQuietly(port);
    releasePort(claimed);
    scan.sample = log;
    scan.finishedAt = new Date().toISOString();
  }
  return scan;
}

export interface PluListResult {
  records: { plu: number; data: string }[];
  stoppedBy: PluScan["stoppedBy"];
  lastCode: string | null;
  lastDetail: string;
}

/** Lee todos los PLU con 5005 sobre un puerto YA abierto (y con el 0001 ya contestado). Solo lectura. */
export async function readPluList(
  port: SerialPort,
  responder: KretzResponder,
  log: DiagnosticExchange[],
  options: { max?: number; timeoutMs?: number; onProgress?: (text: string) => void; shouldStop?: () => boolean } = {}
): Promise<PluListResult> {
  const max = options.max ?? 10000;
  const timeout = options.timeoutMs ?? SLOW_REPLY_MS;
  const result: PluListResult = { records: [], stoppedBy: "fin", lastCode: null, lastDetail: "" };
  let after = 0;
  for (;;) {
    if (options.shouldStop?.()) {
      result.stoppedBy = "cancelado";
      break;
    }
    if (result.records.length >= max) {
      result.stoppedBy = "limite";
      break;
    }
    const arg = String(after).padStart(6, "0");
    let ex = await sendRead(port, log, "leer PLU", responder.link, responder.deviceType, responder.equipmentId, "5005", arg, timeout);
    if (!ex.kretz) ex = await sendRead(port, log, "leer PLU (reintento)", responder.link, responder.deviceType, responder.equipmentId, "5005", arg, timeout);
    if (log.length > 40) log.splice(20, 1); // guardar los primeros 20 y los últimos, no miles
    result.lastCode = ex.kretz?.code ?? null;
    if (!ex.kretz || ex.kretz.code !== "01") {
      result.stoppedBy = ex.kretz ? "fin" : "error";
      result.lastDetail = ex.kretz ? describeKretzCode(ex.kretz.code) : ex.rx ? `respuesta no reconocida: ${ex.rx}` : "sin respuesta";
      break;
    }
    const plu = Number(ex.kretz.data.slice(0, 6));
    if (!Number.isFinite(plu) || plu <= after) {
      result.stoppedBy = "error";
      result.lastDetail = `la balanza devolvió el PLU ${ex.kretz.data.slice(0, 6)} después del ${after}: se corta para no dar vueltas`;
      break;
    }
    result.records.push({ plu, data: ex.kretz.data });
    after = plu;
    options.onProgress?.(`Leyendo productos de la balanza… ${result.records.length} (va por el PLU ${plu})`);
  }
  return result;
}

const BACKUP_KEY = "patagonia-scale-plu-backup";

export function savePluScan(scan: PluScan): void {
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(scan));
  } catch {
    // muy grande o bloqueado: igual se puede descargar
  }
}

export function getLastPluScan(): PluScan | null {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    return raw ? (JSON.parse(raw) as PluScan) : null;
  } catch {
    return null;
  }
}

/* ------------------------------ guardar el registro ------------------------------ */

const RECORD_KEY = "patagonia-scale-diagnostic-last";

export function saveDiagnosticRecord(record: DiagnosticRecord): void {
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(record));
  } catch {
    // no crítico: igual se muestra en pantalla
  }
}

export function getLastDiagnosticRecord(): DiagnosticRecord | null {
  try {
    const raw = localStorage.getItem(RECORD_KEY);
    return raw ? (JSON.parse(raw) as DiagnosticRecord) : null;
  } catch {
    return null;
  }
}

/** Resumen en texto para soporte (el registro completo va aparte, como JSON). */
export function summarizeDiagnosticRecord(r: DiagnosticRecord): string {
  const lines = [
    `Diagnóstico de balanza (${r.model}) ${r.startedAt} → ${r.finishedAt}`,
    `Puerto: ${r.port}. Número de balanza usado como ID: ${r.balanceNumber}.`,
    `Peso (9600/2): ${r.weight.kg !== null ? `${r.weight.kg} kg` : "no"}; bytes sin pedir: ${r.weight.passiveBytes}; recibido: ${JSON.stringify(r.weight.raw.slice(0, 120))}`,
    `Contestó en modo datos: ${r.responder ? `${linkLabel(r.responder.link)}, equipo "${r.responder.deviceType}${r.responder.equipmentId}"` : "nadie"}.`,
    ...r.reads.map((x) => `Lectura ${x.command}${x.data ? ` (${x.data})` : ""} ${x.label}: código ${x.code ?? "—"} (${x.codeLabel}); datos: ${JSON.stringify(x.dataText.slice(0, 300))}`),
    `Intercambios registrados: ${r.exchanges.length}; con respuesta: ${r.exchanges.filter((e) => e.rx).length}; eco del cable: ${r.exchanges.filter((e) => e.echo).length}.`,
    ...r.exchanges.filter((e) => e.rx).slice(0, 20).map((e) => `  [${e.link}] TX ${e.tx} → RX ${e.rx}${e.echo ? " (ECO)" : ""}`)
  ];
  return lines.join("\n");
}
