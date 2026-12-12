import { SystelClient, type SystelLink } from "../../../inventory/systel/systel-client";
import { takeSystelBackup, type SystelBackup } from "../../../inventory/systel/systel-backup";
import type { SystelExchangeLog } from "../../../inventory/systel/systel-client";
import { discoverSystelLink, loadSavedSystelLink, saveSystelLink, type SystelFoundLink } from "../../../inventory/systel/systel-discovery";
import type { SystelLinkEvent } from "../../../inventory/systel/systel-serial";
import { LAYOUT_INFO, pluEanSetting, rawToPesos, type SystelLayout } from "../../../inventory/systel/systel-plu";
import { takeProductBackup, UNIT_TICKET_CODE, WEIGHED_TICKET_CODE } from "../../../inventory/systel/systel-product-barcode";
import { saveSystelLabelTemplates, saveSystelPluBarcodes } from "../../../sale/systel-label-format";
import type { ScaleCatalogItem, ScaleLink, ScaleSaleProfile } from "../../sale/profile";
import type { ScaleSetup } from "../../sale/scale-sale-service";
import { canWrite, SCALE_CAPABILITIES, systelLimits, type ScaleModelId } from "../capabilities";
import { preflightProducts, type PreflightResult } from "../preflight";
import { FRIENDLY_MESSAGES, FriendlyError, SENT_AND_CHECKED } from "../friendly";
import type { EngineContext, PendingItem, PreparedSync, ProductProblem, ProgressFn, ScaleAdapter, ScaleCatalogEntry, ScaleSession, SyncOutcome } from "../types";
import { ensureSystelSectors, planSystelPush, PROOF_NAME, proveSystelWrite, runSystelPush, scaleOnly, type PushItem, type PushProduct, type WriteProofResult } from "./systel-push";
import type { TypeByteMode } from "../../../inventory/systel/systel-product-barcode";
import type { SystelPlu } from "../../../inventory/systel/systel-plu";
import { EMPTY_SCALE_MESSAGE, emptyScaleTemplates } from "./systel-empty-template";
import { readSystelScoped, systelScopedKey, writeSystelScoped } from "../../../inventory/systel/systel-local-keys";
import { systelTicketCodes } from "../../label-spec";
import type { PrefixAllocation } from "../../label-spec-service";

/**
 * Systel (Cuora Max y familia), Patagonia → balanza. Reutiliza, sin cambiarlos:
 * - systel-discovery: encontrar la balanza en el cable (solo lectura);
 * - systel-backup: leer lo que tiene, para armar cada producto sobre lo que ya hay y para la copia previa;
 * - la función 61 (producto completo) con la misma relectura y restauración que se usó en Los gringos el 14/10;
 * - scale-sale-service: Mostrador sabe qué producto es cada código (migración 119), sin que nadie vincule nada:
 *   el número de la balanza ES el código de Patagonia.
 */

/** Firma y formato de la Cuora Max comprobada en una balanza real (Los gringos, 14/10/2026). */
export const SYSTEL_VERIFIED = [{ protocolVersion: "0060", layout: "max60" as SystelLayout }];

/**
 * Límites de número de producto: los del formato y la cantidad de PLU que informa la firma de la balanza (Cuora 2 V4.0:
 * "0001 a 4000 por ejemplo"). REAL GRANJAVIER 22/11/2026, Cuora Max "P08000": el 9521 daba E6 (fuera de límites) al
 * leerlo y al escribirlo, y frenaba todo el envío. Ninguna Cuora Max real tiene números por encima de su firma.
 */
function layoutLimits(layout: SystelLayout, pluCapacity: number): { maxPlu: number; maxCode: number } {
  const info = LAYOUT_INFO[layout];
  const cap = topPluNumber(layout, pluCapacity);
  return cap > 0 ? { maxPlu: Math.min(info.maxPlu, cap), maxCode: info.maxCode } : info;
}

/**
 * La cantidad de PLU de la firma es el número más alto SOLO en la Cuora 2 y en la Max 6.0. En la Max 7.0 no: REAL
 * El Dorado (firma "P03000") tiene y acepta los productos 4001, 6008 y 7014. 0 = no se sabe (manda el formato).
 */
export function topPluNumber(layout: SystelLayout, pluCapacity: number): number {
  return (layout === "cuora2" || layout === "max60") && pluCapacity > 0 ? pluCapacity : 0;
}

export const PRODUCT_BACKUP_KEY = "patagonia-systel-product-backup";

/** Código de barras propio que Patagonia escribe en cada producto (Cuora Max): por peso y por unidad, 4 cifras de producto. */
const SYSTEL_WEIGHED_LABEL = WEIGHED_TICKET_CODE;
const SYSTEL_UNIT_LABEL = UNIT_TICKET_CODE;

/**
 * Cuora Max con PLU de 6 cifras (firmware 6.2 y 7.0): mismas funciones que la 6.0 (protocolo oficial V6.2 y V7.0) y el
 * registro se lee bien en una balanza real (El Dorado, 29/10/2026: firma 0070, formato max7, 254 productos), pero su
 * ESCRITURA no está comprobada en una real. Se habilitan con una prueba en esa misma balanza antes de tocar un producto
 * del cliente (proveSystelWrite): si la prueba no queda idéntica, se frena sin tocar nada del cliente.
 */
export const SYSTEL_PROOF_LAYOUTS: SystelLayout[] = ["max62", "max7", "cuora2"];
/*
 * Cuora 2 (firma 0040, formato cuora2) desde el 17/11/2026: se lee bien en una real (La cosa es con carne, 266
 * productos) y se escribe con la función 4 del protocolo oficial V4.0 (systel-push.ts, cuora2WriteData). Igual que la
 * 6.2/7.0: primero el producto de prueba en un número libre; si no queda idéntico, no se toca nada del cliente.
 */

export function systelVerified(b: Pick<SystelBackup, "signature" | "layout">): boolean {
  return SYSTEL_VERIFIED.some((v) => v.protocolVersion === b.signature?.protocolVersion && v.layout === b.layout);
}

export function systelModelFor(b: Pick<SystelBackup, "signature" | "layout">): ScaleModelId {
  if (systelVerified(b)) return "systel-cuora-max";
  return b.signature && b.layout && SYSTEL_PROOF_LAYOUTS.includes(b.layout) ? "systel-cuora-max" : "systel-otra";
}

/** Balanzas (firma + formato + número) que ya pasaron la prueba de escritura en esta computadora, y cómo. */
export const WRITE_PROOF_KEY = "patagonia-systel-write-proof";

function proofKey(b: Pick<SystelBackup, "signature" | "layout">, number: number): string {
  return `${b.signature?.protocolVersion ?? "?"}/${b.layout ?? "?"}/${number}`;
}

function readProofs(key: string): Record<string, TypeByteMode> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, TypeByteMode>;
  } catch {
    return {};
  }
}

/** Por balanza (C24); una prueba guardada antes con la clave global de la PC se sigue respetando. */
export function loadWriteProof(b: Pick<SystelBackup, "signature" | "layout">, number: number, scaleKey?: string): TypeByteMode | null {
  const k = proofKey(b, number);
  return readProofs(systelScopedKey(WRITE_PROOF_KEY, scaleKey))[k] ?? readProofs(WRITE_PROOF_KEY)[k] ?? null;
}

export function saveWriteProof(b: Pick<SystelBackup, "signature" | "layout">, number: number, mode: TypeByteMode, scaleKey?: string): void {
  const key = systelScopedKey(WRITE_PROOF_KEY, scaleKey);
  const all = readProofs(key);
  all[proofKey(b, number)] = mode;
  // sin localStorage: la próxima vez se repite la prueba, sobre el mismo producto de prueba
  writeSystelScoped(WRITE_PROOF_KEY, scaleKey, JSON.stringify(all));
}

export interface SystelDeps {
  /** 'balanzas_v2': inicio propio de ESTA balanza (la que ya tiene el suyo lo conserva). Sin esto, el de siempre. */
  allocatePrefix?: (branchId: string, scaleKey: string) => Promise<PrefixAllocation | null>;
  loadSetup: (branchId: string, scaleKey: string) => Promise<ScaleSetup | null>;
  saveCatalog: (branchId: string, profile: Omit<ScaleSaleProfile, "catalog"> & { model?: string }, catalog: ScaleCatalogItem[]) => Promise<unknown>;
  setLinks: (branchId: string, scaleKey: string, links: ScaleLink[]) => Promise<unknown>;
  setActive: (branchId: string, scaleKey: string, active: boolean) => Promise<unknown>;
  /** `scaleKey`: de qué balanza es la copia (cada Systel de la PC tiene la suya). */
  saveLocalBackup: (backup: unknown, scaleKey?: string) => void;
  /** Solo laboratorio y pruebas: permite escribir aunque el envío de productos no esté comprobado en una balanza real. */
  forceWritable?: boolean;
  /** Guardar con la conexión de esta computadora las señales y el número con los que atendió la balanza. */
  onConnectionHints?: (hints: { lines?: { dtr: boolean; rts: boolean }; requestAddress?: number }) => void;
}

/** Copia local del respaldo de productos (la misma que usa "Restaurar desde el respaldo" en el panel de soporte). */
export function saveProductBackupLocally(backup: unknown, scaleKey?: string): void {
  // sin localStorage: el respaldo igual va en el resultado para soporte
  writeSystelScoped(PRODUCT_BACKUP_KEY, scaleKey, JSON.stringify(backup));
}

/** La copia de esa balanza; si no tiene, la que quedó con la clave global de antes (C24). */
export function loadProductBackupLocally(scaleKey?: string): unknown {
  const raw = readSystelScoped(PRODUCT_BACKUP_KEY, scaleKey);
  try {
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

/** Clave de la balanza de antes de la migración 134 (una sola Systel por sucursal). */
export const LEGACY_SYSTEL_KEY = "systel";

interface State {
  backup: SystelBackup;
  products: PushProduct[];
  plan: PushItem[];
  setup: ScaleSetup | null;
  /** Balanza sin productos: modelos para armar los nuevos (si no, vacío). */
  templates: SystelPlu[];
}

export class SystelSession implements ScaleSession {
  model: ScaleModelId = "systel-otra";
  label = SCALE_CAPABILITIES["systel-otra"].label;
  private state: State | null = null;
  /** Todo lo que se le mandó y contestó en esta sesión (para soporte). */
  private readonly log: SystelExchangeLog[] = [];
  /** La última lectura, aunque haya fallado (antes se perdía y el reporte decía solo "no contestó"). */
  private lastBackup: SystelBackup | null = null;

  /** Número de la balanza (el que contestó en la búsqueda): la identifica. */
  private readonly number: number;
  /** A qué número se le hacen los pedidos: el suyo, el 1 o el general (0), el primero que atienda (ver pickAddress). */
  private address: number;
  /** Cómo quedó elegido el número de los pedidos (para soporte). */
  private addressNote = "";
  /** Señales con las que atendió, si no fueron las de siempre (DTR y RTS encendidas). */
  private lines: { dtr: boolean; rts: boolean } | null = null;
  /** Se mandó la 25 y contestó ACK. */
  private released = false;
  /** La balanza esperaba sincronización al encender y quedó en "no esperar" (comprobado releyendo la 39). */
  private syncWaitFixed: boolean | null = null;
  /** La configuración leída dice que espera sincronización al encender (Sinc=1). */
  private startupWaitOn = false;
  /** Resultado de la prueba de escritura en esta balanza (solo firmware sin comprobar). */
  private proof: WriteProofResult | null = null;
  /** Código propio que se escribe en cada producto: el de siempre, o el del perfil de ESTA balanza ('balanzas_v2'). */
  private codes = { weighed: SYSTEL_WEIGHED_LABEL, unit: SYSTEL_UNIT_LABEL };

  constructor(
    private readonly link: SystelLink & { close?: () => Promise<void> },
    address: number,
    private readonly ctx: EngineContext,
    private readonly deps: SystelDeps,
    known: { lines?: { dtr: boolean; rts: boolean }; requestAddress?: number } = {}
  ) {
    this.number = address;
    this.address = known.requestAddress ?? address;
    this.lines = known.lines ?? null;
  }

  private get scaleKey(): string {
    return this.ctx.scaleKey ?? LEGACY_SYSTEL_KEY;
  }

  private client(write = false): SystelClient {
    return new SystelClient(this.link, { address: this.address, log: this.log, ...(write ? { writes: { products: true, productBarcode: true } } : {}) });
  }

  private pushProducts(): PushProduct[] {
    return this.ctx.products.filter((p) => p.active ?? true).map((p) => ({ id: p.id, code: p.code, name: p.name, byWeight: p.unit === "kg", price: p.priceRetail }));
  }

  /**
   * A qué número le hace caso para los pedidos. Real: la Cuora Max de Los gringos (N.º 20) atendió todo pedido hecho
   * al 1 (sesiones buenas del 14/10, "dirección 1"), y una balanza NUEVA del mismo cliente (19/10) contestó la búsqueda
   * como N.º 20 y después no atendió la firma ni el ping hechos a su número. El documento no fija cuál debe usarse
   * (V6.0 págs. 2-3: "Unicast", 0 = "Broadcast"). En vez de suponer, se pide la firma (función 2, solo lectura) a su
   * número, al 1 y al general, y se usa el primero que la entrega. Con el general (0) se acepta UNA sola respuesta por
   * pedido (SystelClient descarta las ambiguas), así que no se confunde con otra balanza en el mismo cable.
   */
  /** Marca en el intercambio (para leer el reporte solo): qué cambió y a qué hora. */
  private mark(text: string): void {
    this.log.push({ step: text, fn: 0, tx: "", rx: "", rxText: "", ms: 0, result: `marca ${new Date().toISOString()}` });
  }

  private async pickAddress(onProgress: ProgressFn): Promise<boolean> {
    this.mark(`señales: ${this.lines ? `DTR ${this.lines.dtr ? "encendida" : "apagada"}, RTS ${this.lines.rts ? "encendida" : "apagada"} (guardadas)` : "DTR y RTS encendidas (las de siempre)"}; pedidos a su número, al 1 y al general`);
    for (const a of [...new Set([this.address, this.number, 1, 0])]) {
      onProgress("leer", "Leyendo tu balanza…");
      const c = new SystelClient(this.link, { address: a, log: this.log, busyRetryMs: [300, 800, 1500] });
      const sig = await c.signature();
      if (sig) {
        this.address = a;
        this.addressNote = a === this.number ? "su número" : a === 0 ? "general (0): no atendió a su número ni al 1" : "el 1: no atendió a su número";
        return true;
      }
    }
    this.addressNote = "ninguno atendió la firma (su número, 1 y general)";
    return false;
  }

  /**
   * La balanza contestó E1/E2/E3 a todo (atiende el cable pero no los pedidos). Se prueba, SOLO LEYENDO la firma, lo que
   * hace distinto el programa de ejemplo oficial de Systel: señales DTR/RTS (el ejemplo las deja apagadas) y una pausa
   * después de configurar las señales antes del primer pedido (Patagonia hablaba a los 9 ms de abrir). Se queda con la
   * primera combinación que atiende y la guarda para esa balanza (también la usa Mostrador al leer tickets).
   * Real: Cuora Max nueva de Los gringos, 19/10, E3 a 54 pedidos con DTR y RTS encendidas. HIPÓTESIS: que alguna de
   * estas variantes la destrabe; se registra cada intento para soporte.
   */
  private async recoverLines(onProgress: ProgressFn): Promise<boolean> {
    const link = this.link as SystelLink & { setLines?: (dtr: boolean, rts: boolean) => Promise<void> };
    if (!link.setLines) return false;
    const variants = [
      { dtr: false, rts: false, waitMs: 2000 },
      { dtr: true, rts: false, waitMs: 1500 },
      { dtr: false, rts: true, waitMs: 1500 },
      { dtr: true, rts: true, waitMs: 3000 }
    ];
    for (const v of variants) {
      onProgress("leer", "Probando otra forma de hablarle a tu balanza…");
      this.mark(`señales: DTR ${v.dtr ? "encendida" : "apagada"}, RTS ${v.rts ? "encendida" : "apagada"}; espera ${v.waitMs} ms antes del primer pedido`);
      await link.setLines(v.dtr, v.rts);
      await new Promise((r) => setTimeout(r, v.waitMs));
      for (const a of [...new Set([this.number, 1, 0])]) {
        const c = new SystelClient(this.link, { address: a, log: this.log, busyRetryMs: [] });
        if (await c.signature()) {
          this.address = a;
          this.lines = { dtr: v.dtr, rts: v.rts };
          this.addressNote = `atendió con DTR ${v.dtr ? "encendida" : "apagada"} y RTS ${v.rts ? "encendida" : "apagada"}, pedidos al ${a === this.number ? "suyo" : a}`;
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Si rechazó la firma y el ping con todas las señales: ¿rechaza TODO o solo esos pedidos? Se piden una vez, solo
   * lectura, la fecha y hora (28) y la configuración (39). Real, Los gringos 19/10: E3 a 2 y 23. Si alguno contesta,
   * el rechazo es selectivo y el reporte lo muestra (para seguir sin pedirle más pruebas al cliente).
   */
  private async probeOtherReads(onProgress: ProgressFn): Promise<void> {
    const link = this.link as SystelLink & { setLines?: (dtr: boolean, rts: boolean) => Promise<void> };
    await link.setLines?.(true, true);
    this.mark("otras lecturas: fecha y hora (28) y configuración (39), una vez cada una, a su número y al general");
    for (const a of [...new Set([this.number, 0])]) {
      onProgress("leer", "Probando otra forma de hablarle a tu balanza…");
      const c = new SystelClient(this.link, { address: a, log: this.log, busyRetryMs: [] });
      await c.clock();
      await c.config();
    }
  }

  /**
   * Último paso documentado ante "E3 a todo": la función 25 (liberar el equipo), una vez a su número y una al general,
   * y se vuelve a pedir la firma. HIPÓTESIS, no causa comprobada: el protocolo dice que una balanza bloqueada esperando
   * sincronización contesta el ping con estado "S" (no E3). Lo que conteste la 25 (ACK, E3, nada) queda en el reporte.
   */
  private async tryReleaseSync(onProgress: ProgressFn): Promise<boolean> {
    const link = this.link as SystelLink & { setLines?: (dtr: boolean, rts: boolean) => Promise<void> };
    await link.setLines?.(true, true);
    this.mark("liberar el equipo (función 25, documentada): una vez a su número y una al general");
    for (const a of [...new Set([this.number, 0])]) {
      onProgress("leer", "Probando otra forma de hablarle a tu balanza…");
      const c = new SystelClient(this.link, { address: a, log: this.log, busyRetryMs: [] });
      const r = await c.releaseSync();
      if (r && r.kind === "ack") {
        this.released = true;
        if (await this.pickAddress(onProgress)) {
          this.addressNote = `atendió después de la función 25 (liberar el equipo), pedidos al ${this.address === this.number ? "suyo" : this.address}`;
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Si la configuración dice que espera sincronización al encender (";Sinc=1"), se la apaga con la 35 "N" y se relee la
   * 39 para comprobarlo. Así esa balanza no vuelve a quedar trabada al prenderse. Solo si la 39 se pudo leer.
   */
  private async ensureNoStartupWait(config: { values: Record<string, string> } | null): Promise<"ok" | "sigue" | "frenar"> {
    if (!config || config.values.Sinc !== "1") return "ok";
    this.mark("la balanza espera sincronización al encender (Sinc=1): se apaga con la función 35 N y se relee");
    const c = new SystelClient(this.link, { address: this.address, log: this.log, busyRetryMs: [] });
    const r = await c.disableStartupSyncWait();
    const after = await c.config();
    this.syncWaitFixed = !!(r && r.kind === "ack" && after?.values.Sinc === "0");
    // C16: antes de seguir se relee. Sin poder releer la configuración no se sabe qué quedó: no se mandan productos.
    if (!after) return "frenar";
    // La 35 solo puede tocar "Sinc": si cambió cualquier otro valor, se frena (como con la función 7).
    const keys = new Set([...Object.keys(config.values), ...Object.keys(after.values)]);
    const others = [...keys].filter((k) => k !== "Sinc" && config.values[k] !== after.values[k]);
    if (others.length > 0) {
      this.mark(`después de la 35 N cambió otra cosa de la configuración (${others.join(", ")}): se frena`);
      return "frenar";
    }
    return this.syncWaitFixed ? "ok" : "sigue";
  }

  /** Señales y número con los que atendió esta balanza (se guardan con la conexión). */
  connectionHints(): { lines?: { dtr: boolean; rts: boolean }; requestAddress?: number } {
    return { ...(this.lines ? { lines: this.lines } : {}), ...(this.address !== this.number ? { requestAddress: this.address } : {}) };
  }

  async prepare(onProgress: ProgressFn): Promise<PreparedSync> {
    onProgress("leer", "Leyendo tu balanza…");
    if (!(await this.pickAddress(onProgress)) && systelRefused(this.log) && !(await this.recoverLines(onProgress))) {
      await this.probeOtherReads(onProgress);
      // La 25 cambia el estado de la balanza: solo si la persona lo confirmó en pantalla ("Intentar liberar la balanza").
      if (this.ctx.allowSystelRelease) await this.tryReleaseSync(onProgress);
    }
    this.deps.onConnectionHints?.(this.connectionHints());
    const backup = await takeSystelBackup(this.client(), () => onProgress("leer", "Leyendo tu balanza…"));
    this.lastBackup = backup;
    // Balanza vacía (real Los gringos 13/11: borraron todo a mano): sin un producto no se reconoce el formato ni hay
    // de dónde copiar los nuevos. Con la firma comprobada se usan registros reales de ese modelo.
    const empty = backup.complete && backup.list.length === 0 && !!backup.signature;
    const fallback = empty ? emptyScaleTemplates(backup.signature?.protocolVersion) : null;
    if (fallback) backup.layout = fallback.layout;
    const templates = fallback?.plus ?? [];
    // La 35 cambia la configuración: se manda recién al sincronizar (la persona confirma), no al leer.
    this.startupWaitOn = backup.config?.values.Sinc === "1";
    if (!backup.signature && !backup.ping) {
      // E1/E2/E3 = la balanza contestó por el cable pero no hizo la orden (la Cuora de Los gringos lo hizo 13 veces del
      // 09 al 14/10; el 19/10, otra balanza, no se sabe: se perdió el registro). No es lo mismo que el silencio.
      throw new FriendlyError(systelRefused(this.log) ? "balanza_ocupada" : "no_contesta", `${backup.detail} · pedidos: ${this.addressNote}`);
    }
    this.model = systelModelFor(backup);
    // Mostrador lee las etiquetas con lo que la balanza tiene HOY (formato general y el propio de cada producto), no con
    // lo que quedó guardado en esta PC de otra vez (real El Dorado 29/10: leyó $99.934 como 99,934 kg).
    if (backup.complete && backup.config) {
      saveSystelLabelTemplates(backup.config.values, backup.signature?.priceDecimals ?? 0);
      const dec = backup.signature?.priceDecimals ?? 0;
      saveSystelPluBarcodes(
        Object.fromEntries(backup.plus.map((p) => {
          const ean = pluEanSetting(p.raw, backup.layout ?? undefined);
          return [String(p.code), { type: ean.type, config: ean.config, p1: rawToPesos(p.prices[0] ?? 0, dec), p2: rawToPesos(p.prices[1] ?? 0, dec), name: p.name.trim(), saleType: p.saleType }];
        })),
        true
      );
    }
    this.label = backup.layout === "cuora2" ? "Systel Cuora 2" : SCALE_CAPABILITIES[this.model].label;

    onProgress("comparar", "Comparando con los productos de Patagonia…");
    const setup = this.ctx.online && this.ctx.branchId ? await this.deps.loadSetup(this.ctx.branchId, this.scaleKey) : null;
    // 'balanzas_v2': el inicio de ESTA balanza (si el 20/21 lo usa otra del local, recibe uno libre) y su código propio.
    if (this.ctx.balanzasV2) {
      let spec = this.ctx.labelSpec ?? null;
      // La Cuora 2 no lleva código por producto: imprime con su formato general (E_P/E_U), que Patagonia no le escribe.
      // Asignarle un inicio propio dejaba su perfil con un inicio que nunca imprime (envios-matriz.test.ts).
      if (backup.layout !== "cuora2" && this.ctx.online && this.ctx.branchId && this.ctx.scaleKey && this.deps.allocatePrefix) {
        const a = await this.deps.allocatePrefix(this.ctx.branchId, this.ctx.scaleKey).catch(() => null);
        if (a) spec = a.spec;
      }
      this.codes = systelTicketCodes(spec);
    }
    const layout = backup.layout;
    // Etapa 1: revisión previa con los límites que informó ESTA balanza (layout, decimales y formato de etiqueta).
    const values = backup.config?.values ?? {};
    // C11: el tope del código sale del formato que se ESCRIBE en cada producto (20PPPPCCCCCC: 4 cifras), no del general.
    // La Cuora 2 no lleva código por producto: imprime con el general, así que ahí manda el general.
    const labelFormats = layout === "cuora2" ? [values.E_P, values.E_U] : [this.codes.weighed, this.codes.unit];
    const check: PreflightResult | null = layout
      ? preflightProducts(this.ctx.products, systelLimits(layoutLimits(layout, backup.signature?.pluCapacity ?? 0), backup.signature?.priceDecimals ?? 0, labelFormats))
      : null;
    const readyIds = new Set((check?.ready ?? []).map((p) => p.id));
    const products = this.pushProducts().filter((p) => readyIds.has(p.id));
    const plan = layout ? planSystelPush(backup.plus, layout, backup.signature?.priceDecimals ?? 0, products, { templates, pluCapacity: topPluNumber(layout, backup.signature?.pluCapacity ?? 0), ticketCodes: this.codes }) : [];
    this.state = { backup, products, plan, setup, templates };

    const count = (a: string) => plan.filter((x) => x.action === a).length;
    const writes = count("crear") + count("actualizar");
    const pending: PendingItem[] = plan
      .filter((x) => x.action === "ocupado")
      .map((x) => ({ code: x.number ?? 0, scaleName: x.product.name, byWeight: x.product.byWeight, reason: "ocupado_en_balanza", detail: x.reason, suggestionId: null }));
    const skipped = [...(check?.problems ?? []), ...plan.filter((x) => x.action === "omitir").map((x) => ({ code: x.product.code, name: x.product.name, reason: x.reason }))];
    const extra = scaleOnly(backup.plus, this.pushProducts()).length;
    const notes: string[] = [];
    if (this.startupWaitOn) notes.push("La balanza está configurada para esperar a la computadora cada vez que se prende. Al enviar, Patagonia la deja lista para arrancar sola.");
    if (this.model === "systel-cuora-max" && !systelVerified(backup) && !loadWriteProof(backup, this.number, this.scaleKey)) {
      notes.push(`Es la primera vez que Patagonia le manda productos a esta balanza. Para cuidar tus productos, primero prueba con uno de mentira, "${PROOF_NAME}" a $1, en un número libre. Si algo no sale igual, frena sin tocar nada. Ese producto de prueba queda en la balanza y lo podés borrar desde ahí.`);
    }
    if (!backup.complete) notes.push("No se pudo leer toda la balanza. Probá de nuevo; si sigue, avisá a soporte.");
    const changing = count("actualizar");
    if (changing) notes.push(`${changing === 1 ? "1 producto que ya está" : `${changing} productos que ya están`} en la balanza cambia de precio o nombre. Si usás los totales de venta que guarda la balanza, sacalos antes de enviar: pueden volver a cero. Las ventas de Patagonia no cambian.`);
    if (extra) notes.push(extra === 1 ? "La balanza tiene 1 producto que no está en Patagonia: no se toca." : `La balanza tiene ${extra} productos que no están en Patagonia: no se tocan.`);
    const allowed = canWrite(this.model, "sendProducts") || (this.deps.forceWritable === true && this.model === "systel-cuora-max");
    const writable = allowed && !!layout && backup.complete;
    const linked = !!setup?.active && plan.every((x) => x.action !== "sin_cambios" || setup.links.some((l) => l.code === x.number && l.kind === "product" && l.productId === x.product.id));
    // Una balanza vacía nunca está "al día" (antes decía "ya tiene los mismos productos" con 0 productos).
    // Un modelo que no se puede escribir solo está "al día" si la balanza ya tiene cada producto igual. Antes, sin plan
    // (o todo "omitir"), decía "ya está igual" con 0 productos y nunca avisaba que el modelo no recibe productos
    // (real La cosa es con carne, Systel no comprobada, 17/11).
    const upToDate = writes === 0 && linked && !(empty && !fallback) && (writable || (plan.length > 0 && plan.every((x) => x.action === "sin_cambios")));
    return {
      model: this.model,
      label: this.label,
      scaleProducts: products.length,
      ready: count("sin_cambios"),
      writes,
      newLinks: 0,
      pending,
      priceDiffs: 0,
      canWrite: writable,
      upToDate,
      notes,
      skipped,
      warnings: check?.warnings ?? [],
      ...(!writable && !upToDate
        ? {
            // Antes decía "falta habilitarla: lo hace soporte en unos minutos", pero no hay nada que soporte pueda tocar:
            // un modelo se habilita solo después de una prueba con la balanza real (capabilities.ts). Real Giuseppe, 27/10.
            blocker: empty && !fallback
              ? EMPTY_SCALE_MESSAGE
              : allowed
              ? "No se pudo leer toda la balanza. Tocá \"Conectar balanza\" otra vez."
              : `Tu balanza está conectada y Patagonia pudo leerla, pero este modelo de Systel todavía no está comprobado para recibir productos. Para no arriesgar los productos y precios de tu balanza, no se le mandó nada. Soporte de Patagonia tiene que hacer una prueba con vos antes de habilitarla: escribinos por WhatsApp al 11 2787-1634.`
          }
        : this.ctx.canManageLinks === false && !upToDate
          ? { blocker: "Para mandar los productos a la balanza tiene que entrar el dueño o un administrador de Patagonia." }
          : {})
    };
  }

  async sync(prepared: PreparedSync, onProgress: ProgressFn, opts: { allowReplace?: boolean } = {}): Promise<SyncOutcome> {
    const st = this.state;
    if (!st || !st.backup.layout || prepared.blocker || !prepared.canWrite) throw new Error("primero hay que leer la balanza");
    // Avisado en las notas antes de confirmar "Sincronizar productos".
    // Cada producto pedido que no quedó grabado y releído igual, con su motivo (envios-fallas.test.ts). Antes un envío
    // frenado no informaba ninguno y el historial decía "1 fallado" aunque faltaran todos.
    const notDone = (items: PushItem[], done: { number: number }[], stoppedAt: number | null, detail: string): ProductProblem[] =>
      items
        .filter((x) => x.number !== null && (x.action === "crear" || x.action === "actualizar" || x.action === "reemplazar") && !done.some((w) => w.number === x.number))
        .map((x) => ({ code: x.product.code, name: x.product.name, reason: x.number === stoppedAt ? `no quedó comprobado en la balanza (${detail})` : "no se mandó: el envío se frenó antes de llegar a este producto" }));
    const startup = this.startupWaitOn ? await this.ensureNoStartupWait(st.backup.config) : "ok";
    if (startup === "frenar") {
      return { ok: false, verified: 0, message: FRIENDLY_MESSAGES.frenado, pending: prepared.pending, failures: notDone(st.plan, [], null, ""), support: { etapa: "35 N", detail: "después de la función 35 N no se pudo comprobar la configuración (función 39)" } };
    }
    const startupNote = startup === "sigue" ? " Ojo: la balanza no aceptó dejar de esperar a la PC cada vez que se prende; si al prenderla se queda trabada, avisá a soporte." : "";
    const layout = st.backup.layout;
    const plan = opts.allowReplace ? planSystelPush(st.backup.plus, layout, st.backup.signature?.priceDecimals ?? 0, st.products, { replace: true, templates: st.templates, pluCapacity: topPluNumber(layout, st.backup.signature?.pluCapacity ?? 0), ticketCodes: this.codes }) : st.plan;
    const toWrite = plan.filter((x) => x.action === "crear" || x.action === "actualizar" || x.action === "reemplazar");

    let written: { number: number }[] = [];
    if (toWrite.length > 0) {
      onProgress("sincronizar", "Guardando una copia de tu balanza antes de cambiar nada…");
      const writer = this.client(true);
      // Firmware sin comprobar (6.2 / 7.0): primero la prueba en un número libre; sin ella no se toca nada del cliente.
      let mode: TypeByteMode = systelVerified(st.backup) ? "ascii" : loadWriteProof(st.backup, this.number, this.scaleKey) ?? "ascii";
      if (!systelVerified(st.backup) && !loadWriteProof(st.backup, this.number, this.scaleKey)) {
        onProgress("sincronizar", "Probando tu balanza con un producto de prueba…");
        this.proof = await proveSystelWrite(writer, layout, st.backup.plus, st.backup.signature?.priceDecimals ?? 0, st.backup.signature?.pluCapacity ?? 0);
        if (!this.proof.ok || !this.proof.mode) {
          return { ok: false, verified: 0, message: FRIENDLY_MESSAGES.frenado, pending: prepared.pending, failures: notDone(toWrite, [], null, ""), support: { etapa: "prueba", prueba: this.proof } };
        }
        mode = this.proof.mode;
        saveWriteProof(st.backup, this.number, mode, this.scaleKey);
      }
      const modePlan = mode === "ascii" ? plan : planSystelPush(st.backup.plus, layout, st.backup.signature?.priceDecimals ?? 0, st.products, { replace: !!opts.allowReplace, mode, templates: st.templates, pluCapacity: topPluNumber(layout, st.backup.signature?.pluCapacity ?? 0), ticketCodes: this.codes });
      // Balanza vacía: el sector de los modelos tiene que existir (si lo borraron, cada producto da E7).
      if (st.templates.length > 0) {
        onProgress("sincronizar", "Revisando los sectores de tu balanza…");
        const sectors = await ensureSystelSectors(writer, st.templates.map((t) => t.sector));
        if (!sectors.ok) return { ok: false, verified: 0, message: FRIENDLY_MESSAGES.frenado, pending: prepared.pending, failures: notDone(toWrite, [], null, ""), support: { etapa: "sector", detail: sectors.detail } };
      }
      const existing = toWrite.filter((x) => x.current).map((x) => x.number!);
      if (existing.length) {
        const { backup, missing } = await takeProductBackup(writer, layout, existing);
        if (missing.length) return { ok: false, verified: 0, message: FRIENDLY_MESSAGES.no_contesta, pending: prepared.pending, failures: notDone(toWrite, [], null, ""), support: { etapa: "copia", missing } };
        this.deps.saveLocalBackup(backup, this.scaleKey);
      }
      const r = await runSystelPush(writer, layout, modePlan, (d, t) => onProgress("sincronizar", "Mandando tus productos a la balanza…", d, t), mode);
      written = r.done;
      if (r.stoppedAt !== null) {
        // C12: lo que ya quedó grabado y releído igual está en la balanza; Mostrador tiene que reconocerlo igual.
        // El producto donde frenó solo conserva lo de antes si se comprobó que quedó como estaba.
        const stopped = plan.find((x) => x.number === r.stoppedAt);
        const unknown = stopped && stopped.current && r.restored !== true ? [r.stoppedAt] : [];
        const sentNow = plan.filter((x) => x.number !== null && (x.action === "sin_cambios" || written.some((w) => w.number === x.number)));
        if (sentNow.length > 0) await this.saveForMostrador(st, layout, sentNow, { keepPrevious: true, unknown });
        const total = toWrite.length;
        const partial = written.length > 0 ? ` Quedaron grabados ${written.length} de ${total} productos, y Mostrador ya los reconoce.` : "";
        return { ok: false, verified: r.done.length, message: FRIENDLY_MESSAGES.frenado + partial, pending: prepared.pending, failures: notDone(toWrite, written, r.stoppedAt, r.detail), support: { etapa: "envio", stoppedAt: r.stoppedAt, detail: r.detail, restored: r.restored, grabados: written.length, total } };
      }
    }

    // Mostrador: cada código de la balanza es el producto de Patagonia con ese código (sin vincular a mano).
    onProgress("verificar", "Dejando Mostrador listo…");
    const sent = plan.filter((x) => x.number !== null && (x.action === "sin_cambios" || written.some((w) => w.number === x.number)));
    await this.saveForMostrador(st, layout, sent, { keepPrevious: false, unknown: [] });

    const pending = opts.allowReplace ? [] : prepared.pending;
    return {
      ok: true,
      verified: written.length,
      message: pending.length ? `${SENT_AND_CHECKED} ${pending.length === 1 ? "1 producto no se mandó porque en la balanza ese número es" : `${pending.length} productos no se mandaron porque en la balanza esos números son`} de otro producto. Para poner los de Patagonia, tocá "Volver a sincronizar" y marcá "Reemplazarlos por los de Patagonia".${startupNote}` : SENT_AND_CHECKED + startupNote,
      pending,
      ...(startup === "sigue" ? { support: { etapa: "35 N", detail: "la balanza contestó a la 35 N pero sigue con Sinc=1" } } : {})
    };
  }

  /**
   * Catálogo y vínculos de Mostrador con lo que la balanza tiene. `keepPrevious` (envío frenado a mitad): lo que no se
   * llegó a mandar sigue en la balanza como estaba, así que se conserva lo que Mostrador ya sabía de esos números
   * (salvo `unknown`: el producto donde frenó, si no se pudo comprobar cómo quedó).
   */
  private async saveForMostrador(st: State, layout: SystelLayout, sent: PushItem[], opts: { keepPrevious: boolean; unknown: number[] }): Promise<void> {
    let catalog: ScaleCatalogItem[] = sent.map((x) => {
      // La Cuora 2 no tiene código por producto: imprime con el formato general de la balanza (tipo 0).
      const ean = layout === "cuora2" ? { type: 0, config: null } : { type: 1, config: x.product.byWeight ? this.codes.weighed : this.codes.unit };
      return { code: x.number!, name: x.product.name.slice(0, 18), saleType: x.product.byWeight ? "P" : "U", prices: [x.product.price, 0], eanType: ean.type, eanConfig: ean.config };
    });
    let links: ScaleLink[] = sent.map((x) => ({ code: x.number!, kind: "product" as const, productId: x.product.id }));
    if (opts.keepPrevious && st.setup) {
      const mine = new Set([...sent.map((x) => x.number!), ...opts.unknown]);
      catalog = [...catalog, ...(st.setup.profile.catalog ?? []).filter((c) => !mine.has(c.code))];
      links = [...links, ...st.setup.links.filter((l) => !mine.has(l.code))];
    }
    const values = st.backup.config?.values ?? {};
    if (this.ctx.online && this.ctx.branchId) {
      await this.deps.saveCatalog(
        this.ctx.branchId,
        { scaleKey: this.scaleKey, brand: "systel", model: this.label, weighedFormat: values.E_P ?? null, unitFormat: values.E_U ?? null, totalFormat: values.E_S ?? null, amountDecimals: st.backup.signature?.priceDecimals ?? 0, genericCodes: [] },
        catalog
      );
      await this.deps.setLinks(this.ctx.branchId, this.scaleKey, links);
      await this.deps.setActive(this.ctx.branchId, this.scaleKey, true);
    }
    saveSystelLabelTemplates(values);
    saveSystelPluBarcodes(Object.fromEntries(catalog.map((c) => [String(c.code), { type: c.eanType, config: c.eanConfig, p1: c.prices[0], p2: c.prices[1] ?? 0, name: c.name, saleType: c.saleType }])));
  }

  async close(): Promise<void> {
    await this.link.close?.();
  }

  identity(): Record<string, unknown> {
    return { address: this.number };
  }

  codeFormats(): { weighed: string | null; unit: string | null; total: string | null } | null {
    const v = (this.state?.backup ?? this.lastBackup)?.config?.values;
    return v ? { weighed: v.E_P ?? null, unit: v.E_U ?? null, total: v.E_S ?? null } : null;
  }

  /** Lo leído de la balanza: el número de cada producto es su código en Patagonia (igual que al mandarlos, systel-push). */
  scaleCatalog(): ScaleCatalogEntry[] | null {
    const b = this.state?.backup ?? this.lastBackup;
    if (!b) return null;
    const dec = b.signature?.priceDecimals ?? 0;
    return b.plus.map((p) => ({ number: p.number, name: p.name.trim(), byWeight: p.saleType === "P" || p.saleType === "C", price: rawToPesos(p.prices[0] ?? 0, dec) }));
  }

  supportInfo(): Record<string, unknown> {
    const b = this.state?.backup ?? this.lastBackup;
    return {
      marca: "systel",
      modelo: this.model,
      numero: this.number,
      direccion_pedidos: this.address,
      senales: this.lines ?? "DTR y RTS encendidas",
      liberada_con_25: this.released,
      espera_sincronizacion_apagada: this.syncWaitFixed,
      prueba_escritura: this.proof,
      sincronizacion_inicial: b?.config?.values.Sinc ?? null,
      codigo_en_ticket: b?.config?.values.ETi ?? b?.config?.values.Eti ?? null,
      como_se_eligio: this.addressNote,
      firma: b?.signature ?? null,
      formato: b?.layout ?? null,
      productos: b?.plus.length ?? 0,
      completo: b?.complete ?? null,
      detalle: b?.detail ?? null,
      contesto_ocupada: systelRefused(this.log),
      intercambio_sesion: this.log.slice(-250),
      eventos_sesion: ((this.link as { events?: unknown[] }).events ?? []).slice(-300)
    };
  }
}

/** ¿La balanza contestó con un error de "no hice la orden" (E1/E2/E3)? Es una respuesta, no silencio. */
export function systelRefused(log: SystelExchangeLog[]): boolean {
  // Contestada a otro número (se le habló al 1 y respondió la 20) también cuenta: la trama trae el E3 igual.
  return log.some((l) => /^E[123]$/.test(l.rxText) && !l.result.startsWith("sin respuesta"));
}

/** El adaptador, con la base que le pase quien lo arma (systel-live.ts en la app; dobles en las pruebas). */
export function makeSystelAdapter(deps: SystelDeps): ScaleAdapter {
  return {
    family: "systel",
    async identify(port: SerialPort, ctx: EngineContext, onProgress: ProgressFn): Promise<ScaleSession | null> {
      onProgress("buscar", "Buscando tu balanza…");
      // El intercambio va al reporte de soporte: sin esto, "no contestó" llegaba sin un solo byte (Los gringos, 19/10).
      const log: SystelExchangeLog[] = [];
      const events: SystelLinkEvent[] = [];
      let found: SystelFoundLink | null = null;
      const previous = loadSavedSystelLink();
      try {
        found = await discoverSystelLink(port, log, () => onProgress("buscar", "Buscando tu balanza…"), previous, 350, events);
      } finally {
        if (ctx.diag) {
          ctx.diag.log.push(...log.slice(-300));
          ctx.diag.events.push(...events.slice(-300));
          ctx.diag.steps.push(found ? `systel: contestó el N.º ${found.address}${systelRefused(log) ? " (con E1/E2/E3: está, pero no atiende)" : ""}` : `systel: sin respuesta (${log.length} intentos)`);
        }
      }
      if (!found) return null;
      // Lo que se aprendió de ESTA balanza (señales, número al que atiende) se conserva si es la misma conexión.
      const same = previous && previous.address === found.address && previous.settings.baudRate === found.settings.baudRate;
      const hints = same ? { ...(previous.lines ? { lines: previous.lines } : {}), ...(previous.requestAddress !== undefined ? { requestAddress: previous.requestAddress } : {}) } : {};
      saveSystelLink({ settings: found.settings, address: found.address, ...hints });
      return new SystelSession(found.link, found.address, ctx, deps, hints);
    }
  };
}

