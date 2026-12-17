import assert from "node:assert/strict";
import { test } from "node:test";
import { legacyPilotSetup, pilotCacheKey, pilotSetup, readPilotCache, type PilotRow } from "./pilot-service";

const row: PilotRow = {
  key: "aura", name: "Balanza 1", brand: "Kretz", family: "kretz", model: "Aura",
  weighed: "20PPPPCCCCCC", unit: null, total: null, decimals: 0, generics: [], items: [],
  pilot: { revision: 2, verifiedRevision: 2, weighed: "20PPPPCCCCII", unit: null, total: null, decimals: 2, totalMode: "items", samples: {} },
};
test("caché separada por empresa, sucursal y cajero; desactivado y ausencia no son lo mismo", () => {
  const cached = { enabled: true, profiles: [row] };
  const key = pilotCacheKey("comercio", "centro", "cajera");
  const disabled = pilotCacheKey("comercio", "norte", "cajera");
  const map = new Map([[key, JSON.stringify(cached)], [disabled, JSON.stringify({ enabled: false, profiles: [] })]]);
  const storage = { getItem(k: string) { return map.get(k) ?? null; } };
  assert.deepEqual(readPilotCache(key, storage), cached);
  assert.deepEqual(readPilotCache(disabled, storage), { enabled: false, profiles: [] });
  assert.equal(readPilotCache(pilotCacheKey("comercio", "centro", "encargado"), storage), null);
  assert.equal(readPilotCache(pilotCacheKey("otro comercio", "centro", "cajera"), storage), null);
});
test("para el piloto solo cuenta la revisión verificada; se conserva el formato anterior", () => {
  assert.equal(pilotSetup(row)?.profile.weighedFormat, row.pilot?.weighed);
  assert.equal(legacyPilotSetup(row)?.profile.weighedFormat, row.weighed);
  assert.equal(pilotSetup({ ...row, pilot: { ...row.pilot!, verifiedRevision: 1 } }), null);
});
