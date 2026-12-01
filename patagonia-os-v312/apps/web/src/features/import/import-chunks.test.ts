import assert from "node:assert/strict";
import { test } from "node:test";
import { addCounts, chunks, IMPORT_CHUNK } from "./import-chunks";

test("30.000 productos van en tandas que la base acepta", () => {
  const rows = Array.from({ length: 30001 }, (_, i) => i);
  const parts = chunks(rows, IMPORT_CHUNK);
  assert.equal(parts.length, 16);
  assert.ok(parts.every((p) => p.length <= 3000));
  assert.equal(parts.flat().length, 30001);
  assert.deepEqual(chunks([], 10), []);
});

test("los resultados de cada tanda se suman", () => {
  const a = { created: 1, updated: 2, skipped: 0, stockAdjusted: 1 };
  assert.deepEqual(addCounts(a, { created: 10, updated: 0, skipped: 3, stockAdjusted: 2 }), { created: 11, updated: 2, skipped: 3, stockAdjusted: 3 });
});
