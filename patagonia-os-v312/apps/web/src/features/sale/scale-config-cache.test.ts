import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { installFakeLocalStorage } from "../scales/test-fake-storage";
import { DEFAULT_SCALE_CONFIG } from "./scale-barcode";
import { CARNES_PATAGONIA_CONFIG } from "./scale-real-labels";
import { cachedScaleConfig, scaleConfigLoaded, scaleConfigOnError, scaleConfigSaved, watchScaleConfig, type ScaleConfigState } from "./scale-config-cache";
import { resolveScan } from "./scan-resolve";
import type { Product } from "@patagonia/domain";

describe("formato de etiquetas cuando falla la carga (auditoría 28/10)", () => {
  beforeEach(() => installFakeLocalStorage());

  it("un pase confirmado gana a una lectura anterior y no afecta otras sucursales", async (t) => {
    const states: ScaleConfigState[] = [];
    const stop = watchScaleConfig("b1", async () => null, s => states.push(s));
    t.after(stop);
    scaleConfigSaved("b2", DEFAULT_SCALE_CONFIG);
    scaleConfigSaved("b1", CARNES_PATAGONIA_CONFIG);
    await Promise.resolve();
    assert.deepEqual(states.map(s => s.config), [CARNES_PATAGONIA_CONFIG]);
    assert.deepEqual(cachedScaleConfig("b1")?.config, CARNES_PATAGONIA_CONFIG);
    scaleConfigSaved("b1", null);
    assert.equal(states[1].calibrated, false);
  });

  it("detecta el guardado de otra pestaña y descarta respuestas al salir", async () => {
    const events = new EventTarget();
    const states: ScaleConfigState[] = [];
    const stop = watchScaleConfig("b1", async () => null, s => states.push(s), events);
    scaleConfigLoaded("b1", CARNES_PATAGONIA_CONFIG);
    events.dispatchEvent(Object.assign(new Event("storage"), { key: "patagonia-scale-config-b1" }));
    await Promise.resolve();
    events.dispatchEvent(new Event("focus"));
    stop();
    await Promise.resolve();
    scaleConfigSaved("b1", null);
    assert.deepEqual(states.map(s => s.config), [CARNES_PATAGONIA_CONFIG]);
  });

  it("recupera el formato al volver la conexión y lo revisa al volver a caja", async (t) => {
    const events = new EventTarget();
    let online = false;
    const states: ScaleConfigState[] = [];
    t.after(watchScaleConfig("b1", async () => {
      if (!online) throw new Error("sin red");
      return CARNES_PATAGONIA_CONFIG;
    }, s => states.push(s), events));
    await Promise.resolve();
    assert.equal(states[0].unknown, true);
    online = true;
    events.dispatchEvent(new Event("online"));
    await Promise.resolve();
    events.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    assert.deepEqual(states.slice(1).map(s => s.config), [CARNES_PATAGONIA_CONFIG, CARNES_PATAGONIA_CONFIG]);
  });

  it("sin nada guardado, no se leen etiquetas (antes: formato de fábrica, que lee otro producto)", () => {
    const s = scaleConfigOnError("b1");
    assert.equal(s.unknown, true);
    // Etiqueta real 1-6-5 de Carnes Patagonia: con el de fábrica leía el producto 12 en vez del 123.
    const products = [{ id: "a", code: "12", name: "Otro", unit: "kg", priceRetail: 1000, active: true }] as unknown as Product[];
    assert.equal(resolveScan("2000123012346", products, DEFAULT_SCALE_CONFIG).type, "label", "el de fábrica la lee como el producto 12");
    assert.equal(resolveScan("2000123012346", products, s.config).type, "search");
  });

  it("con internet guarda el formato; sin internet usa el último guardado", () => {
    scaleConfigLoaded("b1", CARNES_PATAGONIA_CONFIG);
    assert.deepEqual(scaleConfigOnError("b1"), { config: CARNES_PATAGONIA_CONFIG, calibrated: true, unknown: false });
    assert.equal(cachedScaleConfig("b2"), null, "es por sucursal");
  });

  it("una sucursal sin calibrar sigue con el formato de fábrica, también sin internet", () => {
    scaleConfigLoaded("b1", null);
    assert.deepEqual(scaleConfigOnError("b1"), { config: DEFAULT_SCALE_CONFIG, calibrated: false, unknown: false });
  });
});
