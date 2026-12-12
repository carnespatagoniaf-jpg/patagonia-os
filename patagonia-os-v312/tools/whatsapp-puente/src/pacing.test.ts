import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canSend, GAP_JITTER_MS, MAX_SENDS_PER_MINUTE, MIN_GAP_MS, newPace, noteSend, reconnectDelayMs } from "./pacing";

describe("ritmo de envío por número", () => {
  it("después de mandar espera el respiro (con algo al azar)", () => {
    const pace = newPace();
    assert.equal(canSend(pace, 1_000), true);
    noteSend(pace, 1_000, 0.5);
    assert.equal(canSend(pace, 1_000 + MIN_GAP_MS), false);
    assert.equal(canSend(pace, 1_000 + MIN_GAP_MS + GAP_JITTER_MS / 2), true);
  });

  it("no pasa del tope por minuto, y al minuto se libera", () => {
    const pace = newPace();
    let now = 0;
    for (let i = 0; i < MAX_SENDS_PER_MINUTE; i++) {
      assert.equal(canSend(pace, now), true, `envío ${i + 1}`);
      noteSend(pace, now, 0);
      now += MIN_GAP_MS;
    }
    assert.equal(canSend(pace, now), false);
    assert.equal(canSend(pace, 60_000 + MIN_GAP_MS), true);
  });
});

describe("reconexión", () => {
  it("espera cada vez más, con tope de 5 minutos", () => {
    assert.equal(reconnectDelayMs(0, 0), 5_000);
    assert.equal(reconnectDelayMs(1, 0), 10_000);
    assert.equal(reconnectDelayMs(3, 0), 40_000);
    assert.equal(reconnectDelayMs(20, 0), 300_000);
    assert.equal(reconnectDelayMs(20, 1), 360_000);
  });
});
