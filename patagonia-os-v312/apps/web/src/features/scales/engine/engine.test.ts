import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { installFakeLocalStorage } from "../test-fake-storage";
import { FakeCuora } from "../../inventory/systel/systel-fake";
import { pluEanSetting } from "../../inventory/systel/systel-plu";
import { auraName } from "../../inventory/kretz/aura-sync";
import { expectedReportProduct, getReportLabelCode, PluReadError, samePluName, setReportLabelCode, type ReportProductFields } from "../../inventory/scale-serial";
import { SystelSession, type SystelDeps } from "./adapters/systel";
import { KretzSession, kretzModelForLetter, makeKretzAdapter, type KretzIO } from "./adapters/kretz";
import { connectScale } from "./engine";
import { setScaleFeatures } from "../scale-flags";
import { FriendlyError, friendlyKind, friendlyMessage } from "./friendly";
import { familyOrder, loadRememberedScale, rememberScale } from "./memory";
import type { EngineContext, EngineProduct, ScaleAdapter, ScaleSession } from "./types";
import type { ScaleLink } from "../sale/profile";

const noop = () => {};

// ── Systel: registros REALES de Los gringos (respaldo 14/10, huella b8c2d441), uno de cada forma ─────────────
const T1 = "\u0001";
const T0 = "\u0000";
const Z = "0".repeat(56);
const SP = "0".repeat(44) + "          0 ";
const GRINGOS: [number, string][] = [
  [1, `00010ALPINA CAJON DE   08200007800000001010000U00000000N                              ${Z}${T1}000000000000N`],
  [4, `00040POLLO ENTEROxKG   00520000000000004010000P00000000N                              ${Z}${T1}000000000000N`],
  [13, `00130PECHUGA S/H x1x3  00920000900000013010000P00000000N                              ${SP}${T1}20PPPPCCCCCCN`],
  [86, `00860CRINKLE KG        00900000000000086010000P00000000N                              ${SP}${T0}20PPPPCCCCCCN`],
  [97, `00970BOCADITOS CAJA    05200004900000097010000U00000000N                              ${SP}${T0}21PPPPCCCCCCN`],
  [98, `00981ARABES            00090000090000098080000U00000000N                              ${Z}${T1}000000000000N`]
];
const P = (id: string, code: string, name: string, unit = "kg", priceRetail = 0): EngineProduct => ({ id, code, name, unit, priceRetail });
const GRINGOS_PRODUCTS = [P("p1", "1", "ALPINA CAJON DE 15 KG", "unit"), P("p4", "4", "POLLO ENTEROxKG"), P("p13", "13", "PECHUGA S/H x1x3"), P("p86", "86", "CRINKLE KG"), P("p78", "78", "ARABES", "unit"), P("p103", "103", "BOC.MUZ X CAJA", "box")];

function cuora(protocol = "0060") {
  const f = new FakeCuora("max60", { address: 20, protocol, typeByteAccepted: "ascii", loteNulOnWrite: true });
  for (const [n, raw] of GRINGOS) f.plus.set(n, raw);
  return f;
}

function fakeDb(initial: ScaleSetup | null = null) {
  const calls: { catalog?: { code: number; eanConfig: string | null }[]; links?: ScaleLink[]; active?: boolean; backup?: unknown } = {};
  const deps: SystelDeps = {
    loadSetup: async () => initial,
    saveCatalog: async (_b, _p, catalog) => void (calls.catalog = catalog.map((c) => ({ code: c.code, eanConfig: c.eanConfig }))),
    setLinks: async (_b, _k, links) => void (calls.links = links),
    setActive: async (_b, _k, active) => void (calls.active = active),
    saveLocalBackup: (b) => void (calls.backup = b)
  };
  return { deps, calls };
}
const ctx = (products = GRINGOS_PRODUCTS): EngineContext => ({ branchId: "b1", products, online: true });

beforeEach(() => installFakeLocalStorage());

describe("[SIMULADO, registros REALES] Mi balanza con una Systel Cuora Max: Patagonia → balanza", () => {
  // Patagonia (con precios). 13 ya está igual; 97 en la balanza es otro producto; 78 no está en la balanza; 98 está solo en la balanza.
  const PRODUCTS = [
    P("p1", "1", "ALPINA CAJON DE 15 KG", "unit", 82000),
    P("p4", "4", "POLLO ENTEROxKG", "kg", 5400),
    P("p13", "13", "PECHUGA S/H x1x3", "kg", 9200),
    P("p86", "86", "CRINKLE KG", "kg", 9000),
    P("p97", "97", "PECHUGA MAYORISTA", "kg", 8000),
    P("p78", "78", "ARABES", "unit", 1000),
    P("p500", "500", "SIN PRECIO", "kg", 0),
    P("pX", "VAC-1", "CODIGO RARO", "kg", 100)
  ];
  const lab = (deps: SystelDeps): SystelDeps => ({ ...deps, forceWritable: true });

  it("prepara: qué se manda, qué ya está, qué es de otro producto y qué no se toca", async () => {
    const { deps } = fakeDb();
    const prep = await new SystelSession(cuora(), 20, ctx(PRODUCTS), lab(deps)).prepare(noop);
    assert.equal(prep.model, "systel-cuora-max");
    assert.equal(prep.canWrite, true);
    assert.equal(prep.ready, 1); // 13
    assert.equal(prep.writes, 4); // 1 (nombre), 4 (precio), 86 (código de barras), 78 (nuevo)
    assert.deepEqual(prep.pending.map((x) => x.code), [97]);
    // Etapa 1: cada producto que no va, con su motivo (antes era un conteo en las notas).
    assert.equal(prep.skipped?.filter((x) => /no tiene precio/.test(x.reason)).length, 1);
    assert.equal(prep.skipped?.filter((x) => /código/.test(x.reason)).length, 1);
    assert.ok(prep.notes.some((n) => /La balanza tiene 1 producto que no está en Patagonia: no se toca/.test(n))); // el 98
  });

  it("sincroniza: nombre, precio, forma de venta y código de cada producto; relee; Mostrador queda listo", async () => {
    const f = cuora();
    const { deps, calls } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, true, out.message);
    const read = (n: number) => f.plus.get(n)!;
    assert.equal(read(1).slice(5, 23), "ALPINA CAJON DE 15");
    assert.equal(read(4).slice(23, 29), "005400");
    assert.equal(read(1).slice(29, 35), "078000", "la lista 2 de la balanza no se toca");
    assert.deepEqual(pluEanSetting(read(86)), { type: 1, config: "20PPPPCCCCCC" });
    assert.ok(read(78), "producto nuevo creado");
    assert.equal(read(78).slice(5, 23), "ARABES            ");
    assert.deepEqual(pluEanSetting(read(78)), { type: 1, config: "21PPPPCCCCCC" });
    assert.equal(read(97), GRINGOS.find(([n]) => n === 97)![1], "el 97 (otro producto en la balanza) no se toca");
    assert.equal(read(98), GRINGOS.find(([n]) => n === 98)![1], "lo que Patagonia no tiene no se toca");
    assert.equal(f.plus.has(500), false);
    assert.ok(calls.backup, "copia guardada antes de escribir");
    assert.deepEqual(calls.links!.map((l) => `${l.code}→${l.productId}`).sort(), ["13→p13", "1→p1", "4→p4", "78→p78", "86→p86"]);
    assert.equal(calls.active, true);
    assert.ok(f.received.every((r) => ![5, 9, 26, 32, 42].includes(r.fn)), "nunca borra ni cierra ventas");
  });

  it("si la balanza rechaza un envío con E1 (llegó mal por el cable), lo vuelve a mandar solo y termina (real Quesar 17/11)", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const prep = await s.prepare(noop);
    f.rejectNextWrites = 2;
    const pings = f.received.filter((r) => r.fn === 23).length;
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true, out.message);
    assert.equal(f.plus.get(78)!.slice(5, 23), "ARABES            ");
    assert.ok(f.received.filter((r) => r.fn === 23).length > pings, "antes de reintentar despierta la balanza (ping)");
  });

  it("si se pierde la confirmación pero el producto quedó guardado igual, no frena ni lo repite", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const prep = await s.prepare(noop);
    f.dropNextWriteReplies = 1;
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true, out.message);
  });

  it("un rechazo que no es pasajero (E8) frena enseguida, sin reintentar", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const prep = await s.prepare(noop);
    f.rejectNextWrites = 1;
    f.rejectCode = "E8";
    const before = f.received.filter((r) => r.fn === 61).length;
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, false);
    assert.equal(f.received.filter((r) => r.fn === 61).length - before, 1, "una sola escritura");
  });

  it("si el E1 se repite siempre, después de unos intentos frena sin tocar nada", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const prep = await s.prepare(noop);
    f.rejectNextWrites = 99;
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, false);
    for (const [n, raw] of GRINGOS) assert.equal(f.plus.get(n), raw);
  });

  it("con autorización, reemplaza el número ocupado por el producto de Patagonia", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const out = await s.sync(await s.prepare(noop), noop, { allowReplace: true });
    assert.equal(out.ok, true);
    assert.equal(f.plus.get(97)!.slice(5, 23), "PECHUGA MAYORISTA ");
    assert.equal(out.pending.length, 0);
  });

  it("la segunda vez no escribe nada", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    await s.sync(await s.prepare(noop), noop);
    const before = f.received.length;
    const s2 = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const prep2 = await s2.prepare(noop);
    assert.equal(prep2.writes, 0);
    await s2.sync(prep2, noop);
    assert.ok(f.received.slice(before).every((r) => r.fn !== 61));
  });

  it("si la balanza guarda otra cosa: vuelve a escribir lo que había, lo comprueba y frena sin tocar Patagonia", async () => {
    const f = cuora();
    f.corruptAfterWrite = 4;
    f.corruptOnce = true;
    const { deps, calls } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, false);
    assert.match(out.message, /Frenamos para cuidar tus productos/);
    assert.equal((out.support as { restored: boolean }).restored, true);
    assert.equal(f.plus.get(4)!.slice(23, 29), "005200", "el 4 quedó como estaba");
    // C12 (plan balanzas v2): Mostrador guarda solo lo confirmado (el 1) y lo que ya estaba igual (el 13); nunca el 4.
    assert.deepEqual(calls.catalog?.map((c) => c.code).sort((a, b) => a - b), [1, 13]);
  });

  it("se corta el cable a mitad: frena y en Patagonia guarda solo lo que ya quedó confirmado", async () => {
    const f = cuora();
    const { deps, calls } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const prep = await s.prepare(noop);
    let writes = 0;
    const orig = f.exchange.bind(f);
    f.exchange = async (frame: Uint8Array) => {
      if (frame[1] === 61 && ++writes === 2) f.silent = true;
      return orig(frame);
    };
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, false);
    // C12: el 1 se releyó igual antes del corte; el 4 (donde se cortó) no se sabe cómo quedó y no entra.
    assert.deepEqual(calls.catalog?.map((c) => c.code).sort((a, b) => a - b), [1, 13]);
  });

  it("si alguien cambió la balanza entre la lectura y el envío, no escribe encima", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), lab(deps));
    const prep = await s.prepare(noop);
    f.plus.set(1, f.plus.get(1)!.replace("082000", "099000"));
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, false);
    assert.equal(f.plus.get(1)!.slice(23, 29), "099000");
  });

  it("Cuora Max reconocida (firma 0060, formato max60) y leída completa: se puede escribir sin el build de laboratorio (habilitado 19/10)", async () => {
    const f = cuora();
    const { deps } = fakeDb();
    const s = new SystelSession(f, 20, ctx(PRODUCTS), deps);
    const prep = await s.prepare(noop);
    assert.equal(prep.canWrite, true);
    assert.equal(prep.blocker, undefined);
  });

  it("Systel con otra firma: nunca escribe, aunque sea el build de laboratorio", async () => {
    const f = cuora("0040");
    const { deps } = fakeDb();
    const prep = await new SystelSession(f, 20, ctx(PRODUCTS), lab(deps)).prepare(noop);
    assert.equal(prep.model, "systel-otra");
    assert.equal(prep.canWrite, false);
    // Mensaje honesto (real Giuseppe 27/10): no promete que soporte "la habilita en unos minutos", porque no hay con qué.
    assert.match(prep.blocker!, /todavía no está comprobado/);
    assert.match(prep.blocker!, /no se le mandó nada/);
    assert.doesNotMatch(prep.blocker!, /unos minutos/);
  });

  it("Systel con otra firma y nada para mandar: no dice \"ya está igual\" con 0 productos (real La cosa es con carne 17/11)", async () => {
    const f = cuora("0040");
    // Ya conectada antes (como la del cliente): sin esto el "al día" fallaba por otra razón.
    const { deps } = fakeDb({ active: true, links: [] } as unknown as ScaleSetup);
    const lejos = [{ ...PRODUCTS[0], id: "z", code: "999999" }];
    const prep = await new SystelSession(f, 20, ctx(lejos), lab(deps)).prepare(noop);
    assert.equal(prep.model, "systel-otra");
    assert.equal(prep.writes, 0);
    assert.equal(prep.upToDate, false);
    assert.match(prep.blocker!, /todavía no está comprobado/);
  });

  it("un cajero no puede mandar productos (tiene que ser el dueño o un administrador)", async () => {
    const { deps } = fakeDb();
    const prep = await new SystelSession(cuora(), 20, { ...ctx(PRODUCTS), canManageLinks: false }, lab(deps)).prepare(noop);
    assert.match(prep.blocker!, /dueño o un administrador/);
  });

  // Real Los gringos 13/11: borraron a mano todos los productos de la balanza. Antes el plan quedaba vacío y la pantalla
  // decía "ya tiene los mismos productos que Patagonia".
  it("balanza vacía (Cuora Max comprobada): igual crea todos los productos y los relee", async () => {
    const f = new FakeCuora("max60", { address: 20, protocol: "0060", typeByteAccepted: "ascii", loteNulOnWrite: true });
    // C16 (plan balanzas v2): sin poder leer los sectores (función 11) ahora se frena; la balanza simulada los contesta.
    f.sectors = new Map([[1, "GENERAL           "]]);
    const { deps, calls } = fakeDb({ active: true, links: [] } as unknown as ScaleSetup);
    const s = new SystelSession(f, 20, ctx(PRODUCTS), deps);
    const prep = await s.prepare(noop);
    assert.equal(prep.canWrite, true);
    assert.equal(prep.upToDate, false);
    assert.equal(prep.blocker, undefined);
    assert.equal(prep.writes, 6); // 1, 4, 13, 86, 97, 78 (sin precio y código raro, no)
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true);
    assert.deepEqual([...f.plus.keys()].sort((a, b) => a - b), [1, 4, 13, 78, 86, 97]);
    assert.match(f.plus.get(78)!, /^00781ARABES {12}/);
    assert.equal(f.plus.get(78)![46], "U");
    assert.equal(f.plus.get(97)![46], "P");
    assert.equal(calls.catalog?.length, 6);
  });

  // Real Los gringos 13/11 15:50: balanza vacía y el primer producto (98, sector 01) contestó E7. Borraron el sector.
  const emptyCuora = (sectors: Map<number, string>) => {
    const f = new FakeCuora("max60", { address: 20, protocol: "0060", typeByteAccepted: "ascii", loteNulOnWrite: true });
    f.sectors = sectors;
    f.noSectorsReplyE7 = true;
    return f;
  };

  it("balanza vacía y SIN el sector: lo crea (función 10), lo relee y recién ahí pasa los productos", async () => {
    const f = emptyCuora(new Map());
    const { deps } = fakeDb({ active: true, links: [] } as unknown as ScaleSetup);
    const s = new SystelSession(f, 20, ctx(PRODUCTS), deps);
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, true);
    assert.equal(f.sectors!.get(1), "GENERAL           ");
    assert.equal(f.plus.size, 6);
    const fns = f.received.map((r) => r.fn);
    assert.ok(fns.indexOf(10) < fns.indexOf(61), "el sector antes que los productos");
    assert.equal(fns.filter((x) => x === 10).length, 1);
    assert.deepEqual(f.received.find((r) => r.fn === 10)!.data, "01GENERAL           ");
  });

  it("balanza vacía que YA tiene el sector: no lo toca (la 10 le cambiaría el nombre)", async () => {
    const f = emptyCuora(new Map([[1, "POLLERIA          "]]));
    const { deps } = fakeDb({ active: true, links: [] } as unknown as ScaleSetup);
    const s = new SystelSession(f, 20, ctx(PRODUCTS), deps);
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, true);
    assert.equal(f.received.filter((r) => r.fn === 10).length, 0);
    assert.equal(f.sectors!.get(1), "POLLERIA          ");
    assert.equal(f.plus.size, 6);
  });

  it("balanza vacía que no acepta crear el sector: frena sin mandar ningún producto", async () => {
    const f = emptyCuora(new Map());
    const orig = f.exchange.bind(f);
    f.exchange = async (frame: Uint8Array) => (frame[1] === 10 ? Uint8Array.from([20, 10, 0x45, 0x38, 20 ^ 10 ^ 0x45 ^ 0x38]) : orig(frame));
    const { deps, calls } = fakeDb({ active: true, links: [] } as unknown as ScaleSetup);
    const s = new SystelSession(f, 20, ctx(PRODUCTS), deps);
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, false);
    assert.equal(f.received.filter((r) => r.fn === 61).length, 0);
    assert.equal(f.plus.size, 0);
    assert.equal(calls.catalog, undefined);
  });

  it("balanza vacía de otra firma: no inventa nada y pide cargar un producto a mano (nunca 'ya está al día')", async () => {
    const f = new FakeCuora("max60", { address: 20, protocol: "0040", typeByteAccepted: "ascii", loteNulOnWrite: true });
    const { deps } = fakeDb({ active: true, links: [] } as unknown as ScaleSetup);
    const prep = await new SystelSession(f, 20, ctx(PRODUCTS), lab(deps)).prepare(noop);
    assert.equal(prep.canWrite, false);
    assert.equal(prep.upToDate, false);
    assert.match(prep.blocker!, /no tiene ningún producto/);
    assert.equal(f.plus.size, 0);
  });
});

// ── Kretz: dobles de las funciones de scale-serial (las mismas que usa la pantalla de hoy) ───────────────────
const AURA_NOW = ["000001FRUTILLA        P0000100010500000005", "000002PASTELITOS      N0000200000900000003"];

function auraIO(verdict: "ok" | "diferencia" = "ok") {
  const sent: { plu: number | null; action: string }[][] = [];
  const io: KretzIO = {
    diagnose: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["diagnose"],
    readAuraList: (async () => ({ records: AURA_NOW.map((data) => ({ plu: Number(data.slice(0, 6)), data })), complete: true, detail: "", exchanges: [] })) as unknown as KretzIO["readAuraList"],
    runAuraSync: (async (plan: { plu: number | null; action: string }[]) => {
      const todo = plan.filter((x) => ["crear", "actualizar", "reemplazar"].includes(x.action));
      sent.push(todo);
      return { verdict, detail: "", written: verdict === "ok" ? todo.map((x) => ({ plu: x.plu, action: x.action })) : [], stoppedAt: null, barcode: "ok", before: [], after: [], exchanges: [], openLog: [], startedAt: "", finishedAt: "" };
    }) as unknown as KretzIO["runAuraSync"],
    readReport: (async () => null) as unknown as KretzIO["readReport"],
    sendReport: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["sendReport"]
  };
  return { io, sent };
}

describe("[SIMULADO] Mi balanza con una Kretz Aura (mismo plan y envío que el panel en producción)", () => {
  const products = [P("a", "1", "FRUTILLA", "kg", 1050), P("b", "2", "MILANESA", "kg", 900), P("c", "500", "NUEVO", "unit", 100)];

  it("prepara: nuevo, precio cambiado y un número ocupado por otro producto (no se pisa)", async () => {
    const { io, sent } = auraIO();
    const s = new KretzSession("kretz-aura", ctx(products), "datos", io);
    const prep = await s.prepare(noop);
    assert.equal(prep.writes, 2); // 500 nuevo + 1 FRUTILLA con precio nuevo; el 2 está ocupado
    assert.deepEqual(prep.pending.map((x) => x.code), [2]);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true);
    assert.ok(!sent[0].some((x) => x.plu === 2), "el 2 (PASTELITOS en la balanza) no se toca");
  });

  it("con autorización para reemplazar, el ocupado también se manda", async () => {
    const { io, sent } = auraIO();
    const s = new KretzSession("kretz-aura", ctx(products), "datos", io);
    const prep = await s.prepare(noop);
    const out = await s.sync(prep, noop, { allowReplace: true });
    assert.equal(out.ok, true);
    assert.ok(sent[0].some((x) => x.plu === 2 && x.action === "reemplazar"));
    assert.equal(out.pending.length, 0);
  });

  it("si la balanza guardó otra cosa, se informa con un mensaje simple", async () => {
    const { io } = auraIO("diferencia");
    const s = new KretzSession("kretz-aura", ctx(products), "datos", io);
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, false);
    assert.match(out.message, /Frenamos/);
  });

  it("al sincronizar, Mostrador de la sucursal queda leyendo el código por producto (Pre-Empaque)", async () => {
    const { io } = auraIO();
    const saved: string[] = [];
    const s = new KretzSession("kretz-aura", ctx(products), "datos", { ...io, saveItemConfig: async (b) => void saved.push(b), loadBranchConfig: async () => null });
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, true);
    assert.deepEqual(saved, ["b1"]);
  });

  it("REAL El Abastero 24/11: si la sucursal ya lee las etiquetas de otra balanza (Report LT 1-6-5), la Aura no le cambia el formato", async () => {
    const { io } = auraIO();
    const saved: string[] = [];
    const lt = { prefixLength: 1, pluLength: 6, weightLength: 5, weightDivisor: 1, totalLength: 13, payloadType: "amount" as const };
    const s = new KretzSession("kretz-aura", ctx(products), "datos", { ...io, saveItemConfig: async (b) => void saved.push(b), loadBranchConfig: async () => lt });
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, true);
    assert.deepEqual(saved, []);
  });

  it("El Abastero 25/11: la Aura de esa sucursal recibe el formato con inicio 22 (2202205); las demás el de siempre", async () => {
    // El ajuste de la sucursal viene de companies.features (migración 276), como lo carga AuthProvider.
    setScaleFeatures(["balanza_aura_22@b92aa128-3062-43ea-91f0-97f99469a173"]);
    const { io } = auraIO();
    const sent: (string | undefined)[] = [];
    const run = io.runAuraSync;
    const spy = (async (...args: Parameters<KretzIO["runAuraSync"]>) => { sent.push(args[4]); return run(...args); }) as KretzIO["runAuraSync"];
    const abastero = new KretzSession("kretz-aura", { ...ctx(products), branchId: "b92aa128-3062-43ea-91f0-97f99469a173" }, "datos", { ...io, runAuraSync: spy });
    await abastero.sync(await abastero.prepare(noop), noop);
    const other = new KretzSession("kretz-aura", ctx(products), "datos", { ...io, runAuraSync: spy });
    await other.sync(await other.prepare(noop), noop);
    setScaleFeatures(null);
    assert.deepEqual(sent, ["2202205", undefined]);
  });

  it("si no se puede leer el formato de la sucursal, la Aura no lo toca y la sincronización sigue", async () => {
    const { io } = auraIO();
    const saved: string[] = [];
    const s = new KretzSession("kretz-aura", ctx(products), "datos", { ...io, saveItemConfig: async (b) => void saved.push(b), loadBranchConfig: async () => { throw new Error("sin red"); } });
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, true);
    assert.deepEqual(saved, []);
  });

  it("modo pesaje: no hay nada que sincronizar, se explica qué hacer", async () => {
    const { io } = auraIO();
    const s = new KretzSession("kretz-aura", ctx(products), "peso", io);
    const prep = await s.prepare(noop);
    assert.ok(prep.blocker && /modo pesaje/.test(prep.blocker));
    await assert.rejects(() => s.sync(prep, noop));
  });

  it("nombres como los guarda la Aura (16 letras, sin acentos)", () => {
    assert.equal(auraName("Milanesa de pollo rebozada"), "MILANESA DE POLL");
  });
});

describe("[SIMULADO] Mi balanza con una Kretz Report", () => {
  function reportIO(initial: Record<string, ReportProductFields>, opts: { lie?: string } = {}) {
    const scale = new Map(Object.entries(initial));
    const sent: string[] = [];
    const io: KretzIO = {
      diagnose: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["diagnose"],
      readAuraList: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["readAuraList"],
      runAuraSync: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["runAuraSync"],
      readReport: (async (code: string) => scale.get(code) ?? null) as KretzIO["readReport"],
      sendReport: (async (list: Parameters<KretzIO["sendReport"]>[0]) => {
        for (const p of list) {
          sent.push(p.code);
          const e = expectedReportProduct(p);
          scale.set(p.code, p.code === opts.lie ? { ...e, price: e.price + 1 } : e);
        }
        return { attempted: list.length, skipped: [], noResponse: [], transportErrors: [], responseCodeCounts: { "01": list.length }, failed: [] };
      }) as KretzIO["sendReport"]
    };
    return { io, sent, scale };
  }
  const products = [P("a", "10", "Vacio", "kg", 15000), P("b", "11", "Matambre", "kg", 12000), P("c", "12", "Chorizo", "kg", 8000), P("d", "SIN", "Sin código", "kg", 1)];

  it("lee cada número antes de escribir: nuevo, igual, precio distinto y ocupado por otro", async () => {
    const { io, sent } = reportIO({
      "10": expectedReportProduct({ id: "a", code: "10", name: "Vacio", unit: "kg", priceRetail: 15000 }),
      "11": { ...expectedReportProduct({ id: "b", code: "11", name: "Matambre", unit: "kg", priceRetail: 12000 }), price: 11000 },
      "12": { name: "NALGA", byWeight: true, price: 9000 }
    });
    const s = new KretzSession("kretz-report-lt", ctx(products), "datos", io);
    const prep = await s.prepare(noop);
    assert.equal(prep.ready, 1);
    assert.equal(prep.writes, 1);
    assert.deepEqual(prep.pending.map((x) => x.code), [12]);
    assert.deepEqual(prep.skipped?.map((x) => x.code), ["SIN"]);
    assert.match(prep.skipped![0].reason, /no es un número/);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true);
    assert.equal(out.verified, 1);
    assert.deepEqual(sent, ["11"]);
  });

  it("ruido en el cable al leer (REAL FRICAR 16/12): sigue con los demás; mismo nombre se graba, otro nombre no se toca", async () => {
    const { io, sent } = reportIO({
      "11": { ...expectedReportProduct({ id: "b", code: "11", name: "Matambre", unit: "kg", priceRetail: 12000 }), price: 11000 }
    });
    // 10: lectura rota pero se leyó "VACIO" (es el mismo producto). 12: lectura rota sin nombre legible.
    const broken = new Map<string, string | null>([["10", "VACIO"], ["12", null]]);
    const read = io.readReport;
    let verifying = false;
    io.readReport = (async (code: string) => {
      if (broken.has(code) && !verifying) throw new PluReadError(Number(code), broken.get(code)!);
      return read(code);
    }) as KretzIO["readReport"];
    const s = new KretzSession("kretz-report-lt", ctx(products.slice(0, 3)), "datos", io);
    const prep = await s.prepare(noop);
    assert.equal(prep.writes, 2, "el 10 (mismo nombre) y el 11 (precio distinto)");
    assert.deepEqual(prep.skipped?.map((x) => x.code), ["12"]);
    assert.match(prep.skipped![0].reason, /ruido en el cable\): no se tocó/);
    assert.equal(prep.upToDate, false);
    verifying = true;
    const out = await s.sync(prep, noop);
    assert.deepEqual(sent.sort(), ["10", "11"]);
    assert.equal(out.verified, 2);
  });

  it("si la relectura llega con ruido, se anota ese producto y se verifican los demás", async () => {
    const { io } = reportIO({});
    const read = io.readReport;
    let reads = 0;
    io.readReport = (async (code: string) => {
      reads++;
      if (code === "10" && reads > 3) throw new PluReadError(10, null);
      return read(code);
    }) as KretzIO["readReport"];
    const s = new KretzSession("kretz-report-lt", ctx(products.slice(0, 3)), "datos", io);
    const prep = await s.prepare(noop);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, false);
    assert.equal(out.verified, 2);
    assert.match(out.failures!.map((f) => f.reason).join(" "), /al releerlo llegó con ruido/);
  });

  it("samePluName: mayúsculas, acentos y espacios aparte; nada o muy corto no cuenta", () => {
    assert.equal(samePluName("VACIO", "Vacío"), true);
    assert.equal(samePluName("peceto ", "Peceto"), true);
    assert.equal(samePluName("NALGA", "Peceto"), false);
    assert.equal(samePluName(null, "Peceto"), false);
    assert.equal(samePluName("", "Peceto"), false);
  });

  it("un código de 4 cifras no se manda: la etiqueta 2-3-7 lleva 3 (auditoría 28/10, M2)", async () => {
    const { io, sent } = reportIO({});
    const s = new KretzSession("kretz-report-lt", ctx([P("a", "151", "Salchicha", "kg", 6000), P("b", "1510", "Largo", "kg", 6000)]), "datos", io);
    const prep = await s.prepare(noop);
    assert.deepEqual(prep.skipped?.map((x) => x.code), ["1510"]);
    assert.match(prep.skipped![0].reason, /más de 3 cifras/);
    await s.sync(prep, noop);
    assert.deepEqual(sent, ["151"]);
  });

  it("balanza nueva: el producto de ejemplo de fábrica (\"NOMBRE\") se reemplaza solo, sin tildar nada (real M2 Alimentos)", async () => {
    const { io, sent, scale } = reportIO({ "10": { name: "NOMBRE 00010", byWeight: false, price: 61 } });
    const s = new KretzSession("kretz-report-lt", ctx(products.slice(0, 1)), "datos", io);
    const prep = await s.prepare(noop);
    assert.equal(prep.pending.length, 0, "no lo toma como ocupado");
    assert.equal(prep.writes, 1);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true);
    assert.deepEqual(sent, ["10"]);
    assert.equal(scale.get("10")?.byWeight, true);
  });

  it("mismo nombre y precio pero con impuesto en la balanza (imprimía $12.100 en vez de $10.000): se vuelve a grabar sin impuesto", async () => {
    const vacio = P("a", "1", "vacio", "kg", 10000);
    const { io, sent, scale } = reportIO({ "1": { ...expectedReportProduct({ id: "a", code: "1", name: "vacio", unit: "kg", priceRetail: 10000 }), taxes: 2100 } });
    const s = new KretzSession("kretz-report-lt", ctx([vacio]), "datos", io);
    const prep = await s.prepare(noop);
    assert.equal(prep.ready, 0);
    assert.equal(prep.writes, 1);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true);
    assert.deepEqual(sent, ["1"]);
    assert.equal(scale.get("1")?.taxes, 0);
  });

  it("mismo nombre y precio pero con vencimiento y el nombre repetido abajo (M2 23/11): se vuelve a grabar sin los dos", async () => {
    const roast = P("a", "4", "Roast Beef Novillo G", "kg", 14600);
    const base = expectedReportProduct({ id: "a", code: "4", name: "Roast Beef Novillo G", unit: "kg", priceRetail: 14600 });
    const { io, sent, scale } = reportIO({ "4": { ...base, expiryDays: 5, description: "Roast Beef Novillo G." } });
    const s = new KretzSession("kretz-report-lt", ctx([roast]), "datos", io);
    const prep = await s.prepare(noop);
    assert.equal(prep.ready, 0);
    assert.equal(prep.writes, 1);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true);
    assert.deepEqual(sent, ["4"]);
    assert.equal(scale.get("4")?.expiryDays, 0);
    assert.equal(scale.get("4")?.description, "");
  });

  it("después de mandar, configura el código de barras de las etiquetas (1070) y deja a Mostrador leyéndolo", async () => {
    const { io } = reportIO({});
    const calls: string[] = [];
    io.configureReportBarcode = async () => { calls.push("1070"); return "ok"; };
    io.saveItemConfig = async (branchId: string) => { calls.push(`mostrador:${branchId}`); };
    const c = { ...ctx(products.slice(0, 1)), online: true, branchId: "suc-1" };
    const s = new KretzSession("kretz-report-lt", c, "datos", io);
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, true);
    assert.deepEqual(calls, ["1070", "mostrador:suc-1"]);
  });

  it("etiqueta por peso (Carplat): manda 2112005; sin el pedido, el 2-3-7 de siempre; la balanza ya configurada lo recibe igual", async () => {
    localStorage.clear();
    const vacio = P("a", "10", "Vacio", "kg", 15000);
    const { io } = reportIO({ "10": expectedReportProduct({ id: "a", code: "10", name: "Vacio", unit: "kg", priceRetail: 15000 }) });
    const sent: (string | undefined)[] = [];
    io.configureReportBarcode = async (config?: string) => { sent.push(config); return "ok"; };
    const plain = new KretzSession("kretz-report-lt", { ...ctx([vacio]), scaleKey: "cp" }, "datos", io);
    await plain.sync(await plain.prepare(noop), noop);
    const weight = new KretzSession("kretz-report-lt", { ...ctx([vacio]), scaleKey: "cp", weightBarcode: true }, "datos", io);
    const prep = await weight.prepare(noop);
    assert.equal(prep.upToDate, false, "con el pedido nuevo vuelve a configurar el código");
    await weight.sync(prep, noop);
    assert.deepEqual(sent, [undefined, "2112005"]);
  });

  it("REAL El Abastero 24/11: la Report con importe en pesos vuelve a su 2-5-5 (2002001) y Mostrador lee 1-6-5 en pesos", async () => {
    localStorage.clear();
    const vacio = P("a", "10", "Vacio", "kg", 15000);
    const { io } = reportIO({ "10": expectedReportProduct({ id: "a", code: "10", name: "Vacio", unit: "kg", priceRetail: 15000 }) });
    const sent: (string | undefined)[] = [];
    const saved: unknown[] = [];
    io.configureReportBarcode = async (config?: string) => { sent.push(config); return "ok"; };
    io.saveItemConfig = async (_b: string, config?: unknown) => { saved.push(config); };
    const s = new KretzSession("kretz-report-lt", { ...ctx([vacio]), scaleKey: "ab", pesosBarcode: true }, "datos", io);
    await s.sync(await s.prepare(noop), noop);
    assert.deepEqual(sent, ["2002001"]);
    assert.deepEqual(saved, [{ prefixLength: 1, pluLength: 6, weightLength: 5, weightDivisor: 1, totalLength: 13, payloadType: "amount" }]);
  });

  it("REAL Oliem 25/11: la Report por USB imprime igual que la de red (2112001), manda el ASADO 6000 y Mostrador lee 2-5-5", async () => {
    localStorage.clear();
    const asado = P("s", "6000", "ASADO", "kg", 22000);
    const { io } = reportIO({});
    const sent: (string | undefined)[] = [];
    const saved: unknown[] = [];
    io.configureReportBarcode = async (config?: string) => { sent.push(config); return "ok"; };
    io.saveItemConfig = async (_b: string, config?: unknown) => { saved.push(config); };
    const s = new KretzSession("kretz-report-lt", { ...ctx([asado]), scaleKey: "ol", plu5Barcode: true }, "datos", io);
    const prep = await s.prepare(noop);
    assert.deepEqual(prep.skipped, [], "el código de 4 cifras entra en la etiqueta de 5");
    assert.equal(prep.writes, 1);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true, out.message);
    assert.deepEqual(sent, ["2112001"]);
    assert.deepEqual(saved, [{ prefixLength: 2, pluLength: 5, weightLength: 5, weightDivisor: 1000, totalLength: 13, payloadType: "weight" }]);
  });

  it("código de barras SIEMPRE: con los productos ya iguales igual se configura, y va antes que los productos", async () => {
    localStorage.clear();
    const vacio = P("a", "10", "Vacio", "kg", 15000);
    const { io } = reportIO({ "10": expectedReportProduct({ id: "a", code: "10", name: "Vacio", unit: "kg", priceRetail: 15000 }) });
    const calls: string[] = [];
    io.configureReportBarcode = async () => { calls.push("1070"); return "ok"; };
    const s = new KretzSession("kretz-report-lt", { ...ctx([vacio]), scaleKey: "m2" }, "datos", io);
    const prep = await s.prepare(noop);
    assert.equal(prep.writes, 0);
    assert.equal(prep.upToDate, false, "sin código de barras configurado no está 'todo listo'");
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true);
    assert.deepEqual(calls, ["1070"]);
    assert.equal((await new KretzSession("kretz-report-lt", { ...ctx([vacio]), scaleKey: "m2" }, "datos", io).prepare(noop)).upToDate, true);
  });

  it("si la balanza no acepta el código de barras, no dice 'Listo'", async () => {
    localStorage.clear();
    const { io } = reportIO({});
    io.configureReportBarcode = async () => "rechazada";
    const s = new KretzSession("kretz-report-lt", ctx(products.slice(0, 1)), "datos", io);
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, false);
    assert.equal(out.verified, 1);
    assert.match(out.message, /código de barras/);
  });

  it("verificación: si lo releído no es lo mandado, no dice 'listo'", async () => {
    const { io } = reportIO({}, { lie: "10" });
    const s = new KretzSession("kretz-report-lt", ctx(products.slice(0, 1)), "datos", io);
    const out = await s.sync(await s.prepare(noop), noop);
    assert.equal(out.ok, false);
    assert.deepEqual(out.failures?.map((f) => f.code), ["10"]);
    assert.match(out.failures![0].reason, /precio quedó \$15001 \(tenía que ser \$15000\)/);
  });

  it("modelo Kretz desconocido: solo lectura, sin botón de sincronizar", async () => {
    assert.equal(kretzModelForLetter("H"), "kretz-aura");
    assert.equal(kretzModelForLetter("C"), "kretz-report-lt");
    assert.equal(kretzModelForLetter("Z"), "kretz-otra");
    const { io } = reportIO({});
    const prep = await new KretzSession("kretz-otra", ctx(products), "datos", io).prepare(noop);
    assert.equal(prep.canWrite, false);
    assert.ok(prep.blocker);
  });

  // Real 16/10: la Report LT de Carnes Patagonia (115200, "C") no contestaba porque "Mi balanza" solo la buscaba como Aura.
  function kretzSearchIO(answersAs: "aura" | "report-lt" | null, searched: string[]): KretzIO {
    const diagnose = (async (_p: unknown, o: { modelId?: string } = {}) => {
      searched.push(o.modelId ?? "");
      if (o.modelId !== answersAs) return { verdict: "nada", portLabel: "USB", dataSettings: null, message: "no contestó" };
      return { verdict: "datos", portLabel: "USB", message: "", dataSettings: { baudRate: answersAs === "aura" ? 9600 : 115200, stopBits: answersAs === "aura" ? 2 : 1, deviceType: answersAs === "aura" ? "H" : "C", equipmentId: "01" } };
    }) as unknown as KretzIO["diagnose"];
    return { ...reportIO({}).io, diagnose };
  }

  it("encuentra una Report LT aunque nunca se haya usado en esta PC (busca como Aura y después como Report)", async () => {
    const searched: string[] = [];
    const s = await makeKretzAdapter(kretzSearchIO("report-lt", searched), () => null).identify(port(0x1a86), ctx(products), noop);
    assert.equal(s?.model, "kretz-report-lt");
    assert.deepEqual(searched, ["aura", "report-lt"]);
  });

  it("si en esta PC ya se usó una Report LT, la busca primero así", async () => {
    const searched: string[] = [];
    const s = await makeKretzAdapter(kretzSearchIO("report-lt", searched), () => "report-lt").identify(port(0x1a86), ctx(products), noop);
    assert.equal(s?.model, "kretz-report-lt");
    assert.deepEqual(searched, ["report-lt"]);
  });

  it("una Aura se sigue encontrando en el primer intento", async () => {
    const searched: string[] = [];
    const s = await makeKretzAdapter(kretzSearchIO("aura", searched), () => null).identify(port(0x1a86), ctx(products), noop);
    assert.equal(s?.model, "kretz-aura");
    assert.deepEqual(searched, ["aura"]);
  });

  it("si el cliente eligió Kretz Report, conecta solo como Report (sin pasar por la búsqueda de la Aura)", async () => {
    const searched: string[] = [];
    const s = await makeKretzAdapter(kretzSearchIO("report-lt", searched), () => "aura", "report-lt").identify(port(0x1a86), ctx(products), noop);
    assert.equal(s?.model, "kretz-report-lt");
    assert.deepEqual(searched, ["report-lt"]);
  });

  it("si no contesta de ninguna forma, el detalle de los dos intentos va a soporte", async () => {
    const searched: string[] = [];
    await assert.rejects(() => makeKretzAdapter(kretzSearchIO(null, searched), () => null).identify(port(0x1a86), ctx(products), noop), /aura.*report-lt/);
    assert.deepEqual(searched, ["aura", "report-lt"]);
  });
});

// ── Conectar: permiso, puerto recordado, orden de marcas y errores en palabras simples ─────────────────────
function port(vendor: number, product = 1): SerialPort {
  return { getInfo: () => ({ usbVendorId: vendor, usbProductId: product }) } as unknown as SerialPort;
}
function adapter(family: "systel" | "kretz", answers: boolean, tried: string[], err?: Error): ScaleAdapter {
  return {
    family,
    identify: async () => {
      tried.push(family);
      if (err) throw err;
      return answers ? ({ model: family === "systel" ? "systel-cuora-max" : "kretz-aura", label: family } as unknown as ScaleSession) : null;
    }
  };
}

describe("[SIMULADO] Conectar balanza", () => {
  it("cable FTDI → prueba Systel primero; lo recuerda para la próxima (sin volver a pedir permiso)", async () => {
    const tried: string[] = [];
    let asked = 0;
    const ftdi = port(0x0403, 0x6001);
    const serial = { getPorts: async () => [ftdi], requestPort: async () => (asked++, ftdi) };
    await connectScale(ctx(), noop, { serial, adapters: [adapter("kretz", true, tried), adapter("systel", true, tried)] });
    assert.deepEqual(tried, ["systel"]);
    assert.equal(asked, 1);
    assert.equal(loadRememberedScale()?.usb, "0403:6001");
    await connectScale(ctx(), noop, { serial, adapters: [adapter("kretz", true, tried), adapter("systel", true, tried)] });
    assert.equal(asked, 1, "la segunda vez usa el puerto ya autorizado");
  });

  it("otro chip → Kretz primero; si no contesta, prueba la otra marca", async () => {
    const tried: string[] = [];
    const serial = { getPorts: async () => [], requestPort: async () => port(0x1a86) };
    const s = await connectScale(ctx(), noop, { serial, adapters: [adapter("systel", true, tried), adapter("kretz", false, tried)] });
    assert.deepEqual(tried, ["kretz", "systel"]);
    assert.equal(s.model, "systel-cuora-max");
  });

  it("nadie contesta → mensaje simple (sin datos técnicos)", async () => {
    const serial = { getPorts: async () => [], requestPort: async () => port(0x1a86) };
    await assert.rejects(() => connectScale(ctx(), noop, { serial, adapters: [adapter("kretz", false, []), adapter("systel", false, [])] }), (e: unknown) => e instanceof FriendlyError && e.kind === "no_contesta" && /Revisá que esté prendida/.test(e.message));
  });

  it("cancela la lista de puertos → le decimos que elija la balanza", async () => {
    const serial = { getPorts: async () => [], requestPort: async () => { const e = new Error("No port selected by the user."); e.name = "NotFoundError"; throw e; } };
    await assert.rejects(() => connectScale(ctx(), noop, { serial, adapters: [] }), (e: unknown) => e instanceof FriendlyError && e.kind === "sin_eleccion");
  });

  it("puerto tomado por otra pestaña → no sigue probando marcas", async () => {
    const tried: string[] = [];
    const serial = { getPorts: async () => [], requestPort: async () => port(0x0403) };
    const busy = new Error("Failed to open serial port.");
    busy.name = "InvalidStateError";
    await assert.rejects(() => connectScale(ctx(), noop, { serial, adapters: [adapter("systel", false, tried, busy), adapter("kretz", true, tried)] }), (e: unknown) => e instanceof FriendlyError && e.kind === "puerto_ocupado");
    assert.deepEqual(tried, ["systel"]);
  });

  it("sin Web Serial (celular, Firefox) → usá Chrome o Edge", async () => {
    await assert.rejects(() => connectScale(ctx(), noop, { serial: null, adapters: [] }), (e: unknown) => e instanceof FriendlyError && e.kind === "sin_navegador");
  });

  it("orden recordado y mensajes", () => {
    rememberScale({ model: "kretz-aura", label: "Kretz Aura", family: "kretz", usb: "0403:6001", connectedAt: "", syncedAt: null });
    assert.deepEqual(familyOrder("0403:6001", loadRememberedScale()), ["kretz", "systel"]);
    assert.equal(friendlyKind(new Error("The port is already open.")), "puerto_ocupado");
    // Auditoría 28/10: sin internet ya no se muestra como "otra pestaña usa la balanza".
    const fetchErr = new TypeError("NetworkError when attempting to fetch resource.");
    assert.equal(friendlyKind(fetchErr), "sin_internet");
    const winErr = new Error("Failed to open serial port.");
    winErr.name = "NetworkError";
    assert.equal(friendlyKind(winErr), "puerto_otro_programa");
    assert.ok(!/Error|undefined|properties/.test(friendlyMessage(new TypeError("Cannot read properties of undefined"))));
  });
});

describe("[SIMULADO, registros REALES] Systel que solo atiende pedidos al general (0): igual pasa productos y releé", () => {
  it("lee, sincroniza y verifica usando el número que atiende; la balanza queda con nombre y precio de Patagonia", async () => {
    const f = new FakeCuora("max60", { address: 20, protocol: "0060", typeByteAccepted: "ascii", loteNulOnWrite: true, deafToOwnNumber: true });
    for (const [n, raw] of GRINGOS) f.plus.set(n, raw);
    const { deps } = fakeDb();
    const products = [P("p4", "4", "POLLO ENTEROxKG", "kg", 5400), P("p78", "78", "ARABES", "unit", 1000)];
    const s = new SystelSession(f, 20, ctx(products), deps);
    const prep = await s.prepare(noop);
    assert.equal(prep.model, "systel-cuora-max");
    assert.equal(prep.canWrite, true);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true, out.message);
    assert.equal(f.plus.get(4)!.slice(23, 29), "005400", "precio nuevo en la balanza");
    assert.equal(f.plus.get(78)!.slice(5, 23), "ARABES            ", "producto nuevo creado");
    assert.equal((s.supportInfo() as { direccion_pedidos: number }).direccion_pedidos, 0);
  });
});

describe("Systel: nunca redondea el precio (auditoría 28/10)", () => {
  it("con centavos en una balanza sin decimales, o más caro de lo que entra: se omite con el motivo", async () => {
    const { planSystelPush } = await import("./adapters/systel-push");
    const plan = planSystelPush([], "max62", 0, [
      { id: "a", code: "5", name: "Con centavos", byWeight: true, price: 4599.5 },
      { id: "b", code: "6", name: "Carísimo", byWeight: true, price: 1_500_000 }
    ]);
    assert.deepEqual(plan.map((p) => p.action), ["omitir", "omitir"]);
    assert.match(plan[0].reason, /centavos/);
    assert.match(plan[1].reason, /máximo \$999\.999/);
  });
});

describe("[SIMULADO] Report: formato de etiqueta de la balanza (real Lauda 18/11, NX2)", () => {
  const vacio = { id: "a", code: "1", name: "Molida C.", unit: "kg" as const, priceRetail: 11215 };
  function io(samples: { plu: number; name: string; label: string }[]) {
    const scale = new Map<string, ReportProductFields>();
    setReportLabelCode("01");
    scale.set("1", expectedReportProduct(vacio)); // ya pisado por Patagonia con el "01"
    const x: KretzIO = {
      diagnose: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["diagnose"],
      readAuraList: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["readAuraList"],
      runAuraSync: (async () => { throw new Error("no se usa"); }) as unknown as KretzIO["runAuraSync"],
      readReport: (async (code: string) => scale.get(code) ?? null) as KretzIO["readReport"],
      sendReport: (async (list: Parameters<KretzIO["sendReport"]>[0]) => {
        for (const p of list) scale.set(p.code, expectedReportProduct(p));
        return { attempted: list.length, skipped: [], noResponse: [], transportErrors: [], responseCodeCounts: { "01": list.length }, failed: [] };
      }) as KretzIO["sendReport"],
      readLabelSample: async () => samples,
      setLabelCode: setReportLabelCode
    };
    return { io: x, scale };
  }

  it("copia el formato de los productos viejos y regraba los que tenían el 01", async () => {
    const { io: x, scale } = io([{ plu: 1, name: "MOLIDA C.", label: "01" }, { plu: 37, name: "BONDIOLA/ENTERA", label: "03" }]);
    const s = new KretzSession("kretz-report-lt", ctx([vacio]), "datos", x);
    const prep = await s.prepare(noop);
    assert.equal(getReportLabelCode(), "03");
    assert.equal(prep.writes, 1);
    const out = await s.sync(prep, noop);
    assert.equal(out.verified, 1);
    assert.equal(scale.get("1")?.label, "03");
    setReportLabelCode("01");
  });

  it("si la balanza ya usa el 01 en sus productos, nada cambia", async () => {
    const { io: x } = io([{ plu: 3, name: "ASADO", label: "01" }]);
    const prep = await new KretzSession("kretz-report-lt", ctx([vacio]), "datos", x).prepare(noop);
    assert.equal(getReportLabelCode(), "01");
    assert.equal(prep.ready, 1);
  });

  // REAL Oliem 25/11/2026 (Report NX por red): ASADO 6000 y VACIO 6001 se salteaban por "más de 3 cifras", y en la
  // balanza quedaban los cargados a mano (código 0 en la etiqueta, $2.000 y $4.500 en vez de $22.000 y $24.500).
  const asado = { id: "s", code: "6000", name: "ASADO", unit: "kg" as const, priceRetail: 22000 };
  it("por red la etiqueta lleva 5 cifras: un producto con código 6000 se manda", async () => {
    const { io: x, scale } = io([{ plu: 3, name: "ASADO", label: "01" }]);
    scale.set("6000", { ...expectedReportProduct(asado), price: 2000, code: 0 });
    const s = new KretzSession("kretz-report-lt", ctx([vacio, asado]), "datos", x, { red: true });
    const prep = await s.prepare(noop);
    assert.deepEqual(prep.skipped, []);
    assert.equal(prep.writes, 1, "el ASADO cargado a mano ($2.000, código 0) se reemplaza por el de Patagonia");
    const out = await s.sync(prep, noop);
    assert.equal(out.verified, 1);
    assert.equal(scale.get("6000")?.price, 22000);
    assert.equal(scale.get("6000")?.code, 6000);
  });

  it("por USB (etiqueta 2-3-7) el código 6000 sigue sin mandarse, con el motivo", async () => {
    const { io: x } = io([{ plu: 3, name: "ASADO", label: "01" }]);
    const prep = await new KretzSession("kretz-report-lt", ctx([vacio, asado]), "datos", x).prepare(noop);
    assert.equal(prep.skipped?.length, 1);
    assert.match(prep.skipped![0].reason, /más de 3 cifras/);
  });
});

describe("[SIMULADO, REAL GRANJAVIER 22/11/2026] Systel: un código más alto que la capacidad de la balanza no frena el envío", () => {
  it("el 9521 en una Cuora Max \"P08000\" se omite con el motivo y los demás se mandan", async () => {
    const f = new FakeCuora("max60", { address: 20, protocol: "0060", typeByteAccepted: "ascii", loteNulOnWrite: true });
    for (const [n, raw] of GRINGOS) f.plus.set(n, raw);
    const { deps } = fakeDb();
    const products = [P("p4", "4", "POLLO ENTEROxKG", "kg", 5400), P("p9521", "9521", "Chorizo de Cerdo", "kg", 10000), P("p78", "78", "ARABES", "unit", 1000)];
    const s = new SystelSession(f, 20, ctx(products), deps);
    const prep = await s.prepare(noop);
    assert.equal(prep.canWrite, true);
    const out = await s.sync(prep, noop);
    assert.equal(out.ok, true, out.message);
    assert.equal(f.plus.has(9521), false, "no se intentó escribir el 9521");
    assert.equal(f.plus.get(4)!.slice(23, 29), "005400", "los demás sí se mandaron");
    assert.equal(f.plus.get(78)!.slice(5, 23), "ARABES            ");
    assert.match(JSON.stringify(prep), /9521.*(8\.000|último número)/);
  });
});
