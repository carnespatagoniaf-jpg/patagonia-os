import { buildSystelFrame, describeSystelError, findSystelReplies, parseSystelReply, toCuoraText, toHex, type SystelReply } from "./systel-frame";
import {
  buildNewPluData,
  buildPriceChangeData,
  detectPluLayouts,
  diffPlu,
  expectedAfterPriceChange,
  expectedReadOfNew,
  LAYOUT_INFO,
  parseConfig,
  parsePing,
  parsePluList,
  parseSignature,
  readPluRequest,
  type NewPluInput,
  type PluField,
  type PluListEntry,
  type SystelLayout,
  type SystelPlu,
  type SystelSignature
} from "./systel-plu";
import { mostradorSalesRequest } from "./systel-sales";

/**
 * Cliente Systel (Cuora 2 / Cuora Max). Seguridad primero:
 * - Solo se pueden mandar las funciones de LECTURA de la lista blanca, más 33
 *   (cambio de precio), 61/4 (escribir un PLU) a través de `changePrice` y
 *   `createPlu`, que releen y comparan después de escribir.
 * - Nunca: 5 (borrar PLU), 9 (borrar sector: borra sus PLU), 26 (apagar),
 *   32 (cierre de ventas), 42 (decimales) ni ninguna de configuración.
 * - `createPlu` solo escribe en un número que NO está en la balanza.
 * - Una escritura sin respuesta nunca se reenvía a ciegas: primero se relee.
 */

export interface SystelLink {
  /** Manda una trama y devuelve lo que llegue hasta que la línea quede en silencio (null si no llegó nada). */
  exchange(frame: Uint8Array, options: SystelExchangeOptions): Promise<Uint8Array | null>;
}

export interface SystelExchangeOptions {
  timeoutMs: number;
  quietMs?: number;
  /**
   * Si lo que llegó todavía no es una trama completa (verificación mal), se sigue esperando
   * aunque la línea haga una pausa. Real 2026-10-09 (Los gringos): la lista de PLU llegó
   * cortada en el 503 porque la balanza hizo una pausa de más de 60 ms a mitad de respuesta.
   */
  isComplete?: (rx: Uint8Array) => boolean;
}

/** La respuesta termina en un byte de verificación correcto: si no, es que falta algo. */
export function replyIsComplete(rx: Uint8Array): boolean {
  const r = parseSystelReply(rx);
  return !!r && r.checksumOk;
}

/** Errores de transmisión: la balanza no hizo la orden, se puede volver a pedir. */
const TRANSIENT_ERRORS = new Set(["E1", "E2", "E3"]);

/** 72 = "Reporte de ventas" (V6.0/V6.2/V7): solo consulta, no cambia nada en la balanza. */
export const SYSTEL_READ_FUNCTIONS = [1, 2, 3, 11, 23, 28, 31, 39, 62, 72] as const;
/**
 * Escrituras posibles, cada una solo a través de su método (que relee y compara):
 * 33 cambio de precio, 61/4 alta, 8 formato general del código de barras (setBarcodeFormat, solo con el formato único),
 * 7 SOLO para "imprimir el código de barras en los tickets"
 * (setTicketBarcodes: el otro parámetro de la 7 va con "X" = "el parámetro permanece sin cambio").
 */
export const SYSTEL_WRITE_FUNCTIONS = [4, 7, 8, 10, 25, 33, 35, 61] as const;
/*
 * 8 "Configuración de código de barras" salió de la lista prohibida el 18/12/2026 (protocolo Cuora 2 V4.0 pág. 6, Cuora
 * Max V7 pág. 6, iguales): 1 letra (P pesables, U unitarios, S sumas) + 12 caracteres (0-9 fijos, P código del PLU,
 * C cantidad, I importe, B balanza, S sección, A artículos). Es la única forma de cambiar el formato GENERAL (E_P), que
 * es con el que imprime la Cuora 2 (no tiene código por producto). Solo con companies.features balanza_formato_unico,
 * y quien llama relee la 39 y compara: nunca se da por hecho con el ACK solo. SIN PRUEBA EN UNA BALANZA REAL todavía.
 */
/*
 * 11 (lista de sectores, solo lectura) y 10 (alta de sector) desde el 13/11/2026 (protocolo Cuora Max V6.0 págs. 10-11,
 * V6.2 y V7 iguales): sector = 2 números (01-99) + nombre (18). Real Los gringos: borraron todos los productos a mano y
 * la balanza contestó E7 ("el dato pedido no existe") al primer producto que usaba el sector 01. La 10 solo se manda
 * con la balanza VACÍA y para un sector que la 11 dice que no está (nunca para renombrar uno), y se relee la 11.
 */
/**
 * 25 y 35 salieron de la lista prohibida el 19/10/2026 (protocolo Cuora Max V6.0 págs. 7 y 16-17, V7 igual):
 * - 25 "Indicación de finalización de sincronización. Solicitud de liberar el equipo": IP + 25 + CRC, responde ACK.
 *   Solo marca la base de datos como sincronizada (el ping pasa a estado "T") y libera la balanza si quedó bloqueada al
 *   encender esperando a la PC. No cambia productos, precios ni configuración.
 * - 35 "Esperar sincronización de datos al inicio": IP + 35 + "S"/"N". Patagonia solo manda "N" (que NO espere), y solo
 *   si la configuración (39) dice ";Sinc=1"; después relee la 39 para comprobarlo.
 */
export const SYSTEL_FORBIDDEN_FUNCTIONS = [5, 6, 9, 12, 13, 15, 16, 17, 18, 22, 24, 26, 32, 34, 38, 40, 41, 42, 45, 46, 47, 64, 65, 68, 69, 70, 71, 74, 87];

const WRITE_TOKEN = Symbol("systel-write");

export function assertSystelFunctionAllowed(fn: number, token?: symbol): void {
  if ((SYSTEL_READ_FUNCTIONS as readonly number[]).includes(fn)) return;
  if ((SYSTEL_WRITE_FUNCTIONS as readonly number[]).includes(fn) && token === WRITE_TOKEN) return;
  throw new Error(`Bloqueado: Patagonia no manda la función ${fn} a una balanza Systel.`);
}

export interface SystelExchangeLog {
  step: string;
  fn: number;
  tx: string;
  rx: string;
  rxText: string;
  ms: number;
  result: string;
}

export interface SystelClientOptions {
  /** Número de "Identificación" de la balanza (menú 11 → 3 → 1). */
  address: number;
  timeoutMs?: number;
  /** Esperas entre reintentos de una lectura cuando la balanza contesta E1/E2/E3. */
  busyRetryMs?: number[];
  /**
   * Byte de control en el ALTA (61/4). Por defecto "con": la regla general del documento (V6.0 pág. 3,
   * "Trama de transmisión PC-Balanza: … Verificación") lo incluye en toda trama; cuando Systel quiere
   * decir lo contrario lo aclara (función 87: "Esta función no tiene en cuenta el CRC", pág. 30) y para
   * la 61 no lo aclara; la V4.0 lo pone en la función 4 (pág. 8) y el ejemplo oficial lo agrega siempre.
   * "sin_experimental" existe SOLO para la herramienta de laboratorio (balanza de banco) y nunca se
   * prueba sola: ya no hay reintento automático con la otra forma.
   */
  createChecksum?: "con" | "sin_experimental";
  log?: SystelExchangeLog[];
  /**
   * Escrituras habilitadas POR OPERACIÓN (bloqueadas por defecto, decisión del dueño 2026-10-09).
   * Que una funcione no habilita la otra: en producción salen de SYSTEL_VERIFIED_WRITE_PROFILES
   * (por firma + formato + operación), hoy vacío.
   */
  writes?: { price?: boolean; create?: boolean; ticketBarcodes?: boolean; productBarcode?: boolean; products?: boolean; barcodeFormat?: boolean };
}

export class SystelError extends Error {
  constructor(message: string, readonly reply: SystelReply | null) {
    super(message);
    this.name = "SystelError";
  }
}

export class SystelClient {
  readonly address: number;
  readonly log: SystelExchangeLog[];
  private readonly timeoutMs: number;
  private readonly busyRetryMs: number[];
  private readonly createChecksum: "con" | "sin_experimental";
  private readonly writes: { price: boolean; create: boolean; ticketBarcodes: boolean; productBarcode: boolean; products: boolean; barcodeFormat: boolean };

  constructor(private readonly link: SystelLink, options: SystelClientOptions) {
    this.address = options.address;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.createChecksum = options.createChecksum ?? "con";
    this.log = options.log ?? [];
    this.writes = { price: options.writes?.price === true, create: options.writes?.create === true, ticketBarcodes: options.writes?.ticketBarcodes === true, productBarcode: options.writes?.productBarcode === true, products: options.writes?.products === true, barcodeFormat: options.writes?.barcodeFormat === true };
    this.busyRetryMs = options.busyRetryMs ?? [300, 800, 1500, 3000, 5000];
  }

  /**
   * Manda una función y devuelve la respuesta validada (dirección, función y verificación).
   * En las LECTURAS, ante E1/E2/E3 (la balanza dice que no hizo la orden) se repite la secuencia
   * de arranque comprobada (`wake`) y se reintenta. Las escrituras no se reintentan acá: el cliente
   * relee antes de volver a mandar.
   */
  private async call(step: string, fn: number, data: string, opts: { token?: symbol; checksum?: boolean; timeoutMs?: number; allowTypeByteAt?: number; scaleBytes?: boolean } = {}): Promise<SystelReply | null> {
    const isRead = (SYSTEL_READ_FUNCTIONS as readonly number[]).includes(fn);
    let reply = await this.callOnce(step, fn, data, opts);
    for (const wait of isRead ? this.busyRetryMs : []) {
      if (!(reply && reply.kind === "error" && TRANSIENT_ERRORS.has(reply.errorCode ?? ""))) break;
      await new Promise((r) => setTimeout(r, wait));
      await this.wake();
      reply = await this.callOnce(`${step} (reintento)`, fn, data, opts);
    }
    return reply;
  }

  /**
   * Secuencia de arranque COMPROBADA en la balanza real (Los gringos, 2026-10-09 16:08): ping al
   * número 1 y ping general (0) antes de hablarle a su número. Con esa secuencia contestó bien todo;
   * en las 3 sesiones en que se le habló directo a su número contestó E3 a todo (HIPÓTESIS sobre
   * la causa; ver docs/SYSTEL_DIAGNOSTICO_LOS_GRINGOS.md). Solo función 23 (lectura).
   * Devuelve el número que contestó al ping general, si contestó.
   */
  async wake(): Promise<number | null> {
    if (this.address !== 1) await this.rawCall("arranque: ping al 1", 1, 23, "", 350);
    const r = await this.rawCall("arranque: ping general (0)", 0, 23, "", 350);
    return r && r.checksumOk && r.fn === 23 && r.address >= 1 && r.address <= 99 ? r.address : null;
  }

  private callOnce(step: string, fn: number, data: string, opts: { token?: symbol; checksum?: boolean; timeoutMs?: number; allowTypeByteAt?: number; scaleBytes?: boolean }): Promise<SystelReply | null> {
    assertSystelFunctionAllowed(fn, opts.token);
    return this.rawCall(step, this.address, fn, data, opts.timeoutMs ?? this.timeoutMs, opts.checksum, opts.allowTypeByteAt, opts.scaleBytes);
  }

  /**
   * Manda una orden YA AUTORIZADA (la llaman `callOnce`, que controla la lista blanca, y `wake`,
   * que solo manda la 23). Con 0 (general) la balanza contesta con su propio número.
   */
  private async rawCall(step: string, address: number, fn: number, data: string, timeoutMs: number, checksum?: boolean, allowTypeByteAt?: number, scaleBytes?: boolean): Promise<SystelReply | null> {
    const frame = buildSystelFrame(address, fn, data, { checksum, allowTypeByteAt, scaleBytes });
    const t0 = Date.now();
    // Correspondencia con ESTA orden: misma dirección (o una de 1-99 si se preguntó a la general),
    // misma función, control correcto y UNA sola trama posible. El contenido lo verifica después quien
    // lo interpreta (el número de PLU en la 62, el formato en 2/23/31/39, ACK o En en las escrituras).
    const want = address === 0 ? null : address;
    // Respuestas largas que terminan en "F" (lista 31, reporte 72): un tramo cortado puede dar el XOR
    // bien por casualidad (1 en 256), así que además tiene que terminar en "F" (o ser un error/ACK corto).
    // Real GRANJAVIER 25/11/2026: la Cuora hizo la pausa de antes de la "F" justo después de "N2525V1" y ese "1" era
    // el XOR de todo lo anterior; la 31 no pedía la "F", se cortó ahí y la balanza quedó frenada como "otra".
    const endsWithF = (bytes: Uint8Array) => bytes.length >= 2 && (bytes[bytes.length - 2] === 0x46 || bytes.length <= 6);
    const rx = await this.link.exchange(frame, { timeoutMs, isComplete: (b) => findSystelReplies(b, want, fn).length > 0 && ((fn !== 31 && fn !== 72) || endsWithF(b)) });
    const candidates = rx ? findSystelReplies(rx, want, fn) : [];
    const reply = candidates.length === 1 ? candidates[0].reply : null;
    const loose = rx ? parseSystelReply(rx) : null;
    const prefix = reply && candidates[0].start > 0 ? ` · ${candidates[0].start} bytes previos que no son de esta orden` : "";
    this.log.push({
      step,
      fn,
      tx: toHex(frame),
      rx: rx ? toHex(rx) : "",
      rxText: (reply ?? loose)?.data.replace(/[^\x20-\x7e]/g, ".") ?? "",
      ms: Date.now() - t0,
      result: !rx
        ? "sin respuesta"
        : candidates.length > 1
          ? `AMBIGUA: ${candidates.length} tramas válidas para esta orden (una puede ser de una orden anterior); no se usa`
          : !reply
            ? loose ? "respuesta con otra dirección/función o verificación mal" : "respuesta ilegible"
            : reply.kind + prefix
    });
    return reply;
  }

  async signature(): Promise<SystelSignature | null> {
    const r = await this.call("firma digital", 2, "");
    return r && r.kind === "data" ? parseSignature(r.data) : null;
  }

  async ping(): Promise<{ state: "T" | "D" | "S" } | null> {
    const r = await this.call("ping", 23, "");
    return r && r.kind === "data" ? parsePing(r.data) : null;
  }

  async config(): Promise<{ raw: string; values: Record<string, string> } | null> {
    const r = await this.call("configuración completa", 39, "");
    return r && r.kind === "data" ? { raw: r.data, values: parseConfig(r.data) } : null;
  }

  /**
   * Reporte de ventas de un día (función 72, solo lectura): devuelve los datos tal cual (sin
   * interpretar) para que `parseSalesReport` decida si coinciden con el documento. La respuesta
   * tiene que terminar en "F" y con la verificación correcta; si no, se sigue esperando.
   */
  /** Reporte de ventas de ayer y hoy (ver `mostradorSalesRequest`: la fecha de fin no se incluye). */
  async salesReport(today: Date): Promise<{ data: string } | { error: string; code?: string | null }> {
    return this.salesReportRaw(mostradorSalesRequest(today));
  }

  /** Igual, con los 12 números del pedido tal cual (diagnóstico: probar formas de fecha). */
  async salesReportRaw(request: string): Promise<{ data: string } | { error: string; code?: string | null }> {
    const r = await this.call(`reporte de ventas ${request}`, 72, request, { timeoutMs: Math.max(this.timeoutMs, 20000) });
    if (!r) return { error: "la balanza no contestó el reporte de ventas" };
    if (r.kind === "error") return { error: `la balanza contestó ${r.errorCode} (${describeSystelError(r.errorCode)})`, code: r.errorCode };
    if (r.kind !== "data") return { error: `respuesta inesperada al reporte de ventas: "${r.data.slice(0, 40)}"` };
    return { data: r.data };
  }

  /** Fecha y hora de la balanza (función 28, solo lectura): "HH:MM:SS DD/MM/AA". */
  async clock(): Promise<string | null> {
    const r = await this.call("fecha y hora", 28, "");
    return r && r.kind === "data" ? r.data : null;
  }

  /**
   * Sectores de la balanza (función 11, solo lectura): "NN" + nombre, separados por ";". E7 = no tiene ninguno.
   * null si no contestó o si algún tramo no tiene esa forma (no se adivina: quien llama no escribe nada).
   */
  async sectors(): Promise<{ number: number; name: string }[] | null> {
    const r = await this.call("lista de sectores", 11, "");
    if (!r) return null;
    if (r.kind === "error") return r.errorCode === "E7" ? [] : null;
    if (r.kind !== "data") return null;
    const out: { number: number; name: string }[] = [];
    for (const part of r.data.split(";")) {
      if (part === "" || part === "F") continue;
      const m = /^(\d{2})([\s\S]*)$/.exec(part);
      if (!m) return null;
      out.push({ number: Number(m[1]), name: m[2].trim() });
    }
    return out;
  }

  /** Alta de un sector (función 10): número 01-99 + nombre (18). Bloqueado salvo `writes.products`. No relee: lo hace quien llama. */
  async writeSector(number: number, name: string): Promise<SystelReply | null | "bloqueado"> {
    if (!this.writes.products) return "bloqueado";
    if (!Number.isInteger(number) || number < 1 || number > 99) throw new Error(`sector fuera de rango: ${number}`);
    const data = String(number).padStart(2, "0") + toCuoraText(name, 18);
    return this.call(`crear sector ${number} (función 10)`, 10, data, { token: WRITE_TOKEN });
  }

  async list(): Promise<{ entries: PluListEntry[]; digits: 4 | 6 | null } | null> {
    const r = await this.call("lista de PLU", 31, "", { timeoutMs: Math.max(this.timeoutMs, 15000) });
    if (!r || r.kind !== "data") return null;
    const parsed = parsePluList(r.data);
    return parsed ? { entries: parsed.entries, digits: parsed.digits } : null;
  }

  /**
   * Reconoce el formato leyendo un PLU que existe. Con números de 4 dígitos prueba
   * primero la 62 (Cuora Max V6.0) y, si la balanza no la conoce (E4), la 3 (Cuora 2).
   */
  async detectLayout(existing: number, digits: 4 | 6): Promise<{ layout: SystelLayout; plu: SystelPlu } | { layout: null; detail: string }> {
    const tries: { fn: number; layouts: SystelLayout[] }[] = digits === 6 ? [{ fn: 62, layouts: ["max62", "max7"] }] : [{ fn: 62, layouts: ["max60"] }, { fn: 3, layouts: ["cuora2"] }];
    const details: string[] = [];
    for (const t of tries) {
      const r = await this.call(`reconocer formato (función ${t.fn})`, t.fn, String(existing).padStart(digits, "0"));
      if (!r) {
        details.push(`función ${t.fn}: sin respuesta válida`);
        continue;
      }
      if (r.kind === "error") {
        details.push(`función ${t.fn}: ${describeSystelError(r.errorCode)}`);
        continue;
      }
      const matches = detectPluLayouts(r.data, existing, t.layouts);
      if (matches.length === 1) return { layout: matches[0].layout, plu: matches[0] };
      details.push(`función ${t.fn}: ${matches.length === 0 ? `respuesta de ${r.data.length} caracteres que no encaja con ningún formato documentado` : "encaja con más de un formato"}`);
    }
    return { layout: null, detail: details.join("; ") };
  }

  /** Lee un producto distinguiendo "no existe" (E7) de "no se pudo leer". Para elegir un número LIBRE sin suponer. */
  async readPluStatus(layout: SystelLayout, number: number): Promise<{ plu: SystelPlu } | { missing: true } | { error: string }> {
    const r = await this.call(`leer PLU ${number}`, LAYOUT_INFO[layout].readFn, readPluRequest(layout, number));
    if (!r) return { error: "sin respuesta" };
    if (r.kind === "error") return r.errorCode === "E7" ? { missing: true } : { error: describeSystelError(r.errorCode) };
    if (r.kind !== "data") return { error: "respuesta inesperada" };
    const plu = detectPluLayouts(r.data, number, [layout])[0];
    return plu ? { plu } : { error: "registro con otra forma" };
  }

  async readPlu(layout: SystelLayout, number: number): Promise<SystelPlu | null> {
    const info = LAYOUT_INFO[layout];
    const r = await this.call(`leer PLU ${number}`, info.readFn, readPluRequest(layout, number));
    if (!r || r.kind !== "data") return null;
    return detectPluLayouts(r.data, number, [layout])[0] ?? null;
  }

  /**
   * Función 7, "Configuraciones generales del equipo": 2 letras, "Permitir sumas en modo etiqueta"
   * y "Imprimir el código de barras en los tickets", cada una S/N u "otro valor = el parámetro
   * permanece sin cambio". Igual en los 4 protocolos (V4.0 págs. 16-17, V6.0 17-18, V6.2 y V7 15).
   * Se manda "X" en la primera (no se toca) y S/N en la segunda. Devuelve la respuesta tal cual
   * (ACK, En o null): esto solo no confirma nada, quien llama relee la configuración (39) y compara.
   */
  /** Función 25: "los datos ya están sincronizados, liberá el equipo" (documentada, ver arriba). Devuelve la respuesta. */
  async releaseSync(): Promise<SystelReply | null> {
    return this.callOnce("finalización de sincronización / liberar el equipo (función 25)", 25, "", { token: WRITE_TOKEN });
  }

  /** Función 35 con "N": que la balanza NO espere sincronización al encender. Solo esa opción. */
  async disableStartupSyncWait(): Promise<SystelReply | null> {
    return this.callOnce("no esperar sincronización al encender (función 35, N)", 35, "N", { token: WRITE_TOKEN });
  }

  /**
   * Función 8: formato general del código de barras de los pesables ("P") o unitarios ("U"). Bloqueado salvo
   * `writes.barcodeFormat`. Devuelve la respuesta tal cual: quien llama relee la configuración (39) y compara.
   */
  async setBarcodeFormat(kind: "P" | "U", template: string): Promise<SystelReply | null | "bloqueado"> {
    if (!this.writes.barcodeFormat) return "bloqueado";
    if (!/^[0-9PCIBS]{12}$/.test(template)) throw new Error(`Formato de código de barras inválido: ${template}`);
    return this.call(`formato del código de barras ${kind === "P" ? "pesables" : "unitarios"} = ${template} (función 8)`, 8, kind + template, { token: WRITE_TOKEN });
  }

  async setTicketBarcodes(on: boolean): Promise<SystelReply | null | "bloqueado"> {
    if (!this.writes.ticketBarcodes) return "bloqueado";
    return this.call(`imprimir código por producto en tickets = ${on ? "SI" : "NO"} (función 7)`, 7, `X${on ? "S" : "N"}`, { token: WRITE_TOKEN });
  }

  /**
   * Cambia SOLO el precio de la lista 1 (función 33) y relee para comprobar que todo lo demás quedó igual.
   * `current` tiene que ser una lectura reciente de ese PLU.
   */
  async changePrice(current: SystelPlu, newPriceRaw: number): Promise<WriteOutcome> {
    if (!this.writes.price) return BLOCKED;
    const data = buildPriceChangeData(current, newPriceRaw);
    const expected = expectedAfterPriceChange(current, newPriceRaw);
    const r = await this.call(`cambiar precio PLU ${current.number}`, 33, data, { token: WRITE_TOKEN });
    return this.confirmWrite(current.layout, current.number, r, expected, current);
  }

  /**
   * Escribe un PLU NUEVO (función 61, o 4 en Cuora 2). `knownNumbers` es la lista
   * leída recién: si el número ya existe, no escribe.
   */
  /**
   * Escribe un producto (61) con los datos EXACTOS que arma `systel-product-barcode.ts` (el registro leído, con
   * solo el código de barras cambiado). Bloqueado salvo `writes.productBarcode`. No relee: lo hace quien llama.
   */
  async writePluRaw(layout: SystelLayout, number: number, data: string): Promise<SystelReply | null | "bloqueado"> {
    if (!this.writes.productBarcode) return "bloqueado";
    // El byte del tipo de código (0x01) está 13 lugares antes del final de los datos fijos (antes de ingredientes).
    const end = data[data.length - 1] === "N" ? data.length - 1 : data.length - 101;
    return this.call(`código de barras del producto ${number} (función ${LAYOUT_INFO[layout].writeFn})`, LAYOUT_INFO[layout].writeFn, data, { token: WRITE_TOKEN, allowTypeByteAt: end - 13, scaleBytes: true });
  }

  /**
   * Mi balanza (Patagonia → balanza): escribe el producto COMPLETO (función 61) con los datos que arma
   * scales/engine/adapters/systel-push.ts (nombre, precio, código, forma de venta y código de barras, el resto del
   * registro leído tal cual). Bloqueado salvo `writes.products`. No relee: lo hace quien llama.
   */
  async writeProductRecord(layout: SystelLayout, number: number, data: string): Promise<SystelReply | null | "bloqueado"> {
    if (!this.writes.products) return "bloqueado";
    const end = data[data.length - 1] === "N" ? data.length - 1 : data.length - 101;
    return this.call(`producto ${number} desde Patagonia (función ${LAYOUT_INFO[layout].writeFn})`, LAYOUT_INFO[layout].writeFn, data, { token: WRITE_TOKEN, allowTypeByteAt: end - 13, scaleBytes: true });
  }

  async createPlu(layout: SystelLayout, input: NewPluInput, knownNumbers: Set<number>): Promise<WriteOutcome> {
    if (!this.writes.create) return BLOCKED;
    if (knownNumbers.has(input.number)) return { ok: false, verdict: "ocupado", detail: `el PLU ${input.number} ya existe en la balanza: no se escribe encima`, readBack: null, diff: [] };
    const fresh = await this.readPlu(layout, input.number);
    if (fresh) return { ok: false, verdict: "ocupado", detail: `el PLU ${input.number} ya existe en la balanza: no se escribe encima`, readBack: fresh, diff: [] };
    const data = buildNewPluData(layout, input);
    const expected = expectedReadOfNew(layout, input);
    const fn = LAYOUT_INFO[layout].writeFn;
    // Una sola forma por intento. Si la balanza contesta E5 (largo incorrecto) se frena: NO se prueba la otra.
    const variant = this.createChecksum === "con" ? "con control" : "SIN control (experimental, solo laboratorio)";
    const r = await this.call(`crear PLU ${input.number} (${variant})`, fn, data, { token: WRITE_TOKEN, checksum: this.createChecksum === "con" });
    return this.confirmWrite(layout, input.number, r, expected, null);
  }

  private async confirmWrite(layout: SystelLayout, number: number, reply: SystelReply | null, expected: Omit<SystelPlu, "managedBy" | "raw">, before: SystelPlu | null): Promise<WriteOutcome> {
    if (reply && reply.kind === "error") {
      return { ok: false, verdict: "rechazada", detail: `la balanza rechazó el PLU ${number} (${describeSystelError(reply.errorCode)})`, readBack: null, diff: [] };
    }
    // Se relee SIEMPRE antes de cualquier otra cosa (y antes de un eventual reintento, que nunca es automático).
    const back = await this.readPlu(layout, number);
    if (!reply || reply.kind !== "ack") {
      // Sin respuesta, respuesta ambigua o algo que no es ACK: la escritura queda INDETERMINADA aunque la
      // relectura coincida. Se informa lo que muestra la relectura y no se cuenta como confirmada.
      const shows = !back ? "no se pudo releer" : diffPlu(expected, back).length === 0 ? "la relectura muestra el valor nuevo" : before && diffPlu(expectedAfterPriceChange(before, before.prices[0]), back).length === 0 ? "la relectura muestra el valor anterior" : `la relectura muestra otra cosa (${diffPlu(expected, back).join(", ")})`;
      return { ok: false, verdict: "indeterminado", detail: `la balanza no confirmó la escritura del PLU ${number} (${reply ? `contestó "${reply.data}"` : "sin respuesta o respuesta ambigua"}); ${shows}`, readBack: back, diff: back ? diffPlu(expected, back) : [] };
    }
    if (!back) return { ok: false, verdict: "sin_relectura", detail: `no se pudo releer el PLU ${number} después de escribirlo`, readBack: null, diff: [] };
    const diff = diffPlu(expected, back);
    if (diff.length === 0) return { ok: true, verdict: "confirmado", detail: "", readBack: back, diff };
    if (before && diffPlu(expectedAfterPriceChange(before, before.prices[0]), back).length === 0) {
      return { ok: false, verdict: "sin_cambios", detail: `el PLU ${number} quedó como estaba (la balanza no aplicó el cambio)`, readBack: back, diff };
    }
    return { ok: false, verdict: "diferencia", detail: `el PLU ${number} volvió distinto en: ${diff.join(", ")}`, readBack: back, diff };
  }
}

export interface WriteOutcome {
  ok: boolean;
  verdict: "confirmado" | "indeterminado" | "rechazada" | "ocupado" | "sin_relectura" | "sin_cambios" | "diferencia" | "bloqueado";
  detail: string;
  readBack: SystelPlu | null;
  diff: PluField[];
}

const BLOCKED: WriteOutcome = { ok: false, verdict: "bloqueado", detail: "el envío a la balanza está bloqueado en Patagonia: por ahora solo se lee", readBack: null, diff: [] };
