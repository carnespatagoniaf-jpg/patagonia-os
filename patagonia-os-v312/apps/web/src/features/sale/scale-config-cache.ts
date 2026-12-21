import { DEFAULT_SCALE_CONFIG, type ScaleConfig } from "./scale-barcode";

/**
 * Formato de etiquetas de la sucursal guardado en esta computadora, para que Mostrador nunca lea etiquetas con un
 * formato equivocado. Antes, si la carga fallaba (sin internet, Mostrador abierto offline) se usaba el formato Kretz de
 * fábrica sin avisar: con una etiqueta 1-6-5 (Carnes Patagonia) eso lee otro producto y otros kilos (auditoría 28/10).
 * Sin dependencias de Supabase, para poder probarlo solo.
 */

const key = (branchId: string) => `patagonia-scale-config-${branchId}`;

/** No lee ninguna etiqueta (largo imposible): solo productos por su código exacto. */
export const SCALE_CONFIG_UNKNOWN: ScaleConfig = { ...DEFAULT_SCALE_CONFIG, totalLength: -1 };

export interface ScaleConfigState {
  config: ScaleConfig;
  /** true = la sucursal tiene un formato calibrado (no el de fábrica). */
  calibrated: boolean;
  /** true = no se sabe el formato: las etiquetas no se leen hasta que vuelva la conexión. */
  unknown: boolean;
}

/** Lo que llegó de la base (null = la sucursal no calibró nada: formato de fábrica, como siempre). */
export function scaleConfigLoaded(branchId: string, config: ScaleConfig | null): ScaleConfigState {
  try {
    localStorage.setItem(key(branchId), JSON.stringify({ config }));
  } catch {
    // sin almacenamiento: se usa igual
  }
  return config ? { config, calibrated: true, unknown: false } : { config: DEFAULT_SCALE_CONFIG, calibrated: false, unknown: false };
}

/** El último formato que se cargó bien en esta computadora, o null si nunca. */
export function cachedScaleConfig(branchId: string): ScaleConfigState | null {
  try {
    const raw = localStorage.getItem(key(branchId));
    if (!raw) return null;
    const { config } = JSON.parse(raw) as { config: ScaleConfig | null };
    if (config && !(config.totalLength > 0 && config.pluLength > 0 && config.weightDivisor > 0)) return null;
    return config ? { config, calibrated: true, unknown: false } : { config: DEFAULT_SCALE_CONFIG, calibrated: false, unknown: false };
  } catch {
    return null;
  }
}

/** No se pudo cargar: el último conocido en esta computadora; si no hay, no se leen etiquetas (nunca el de fábrica a ciegas). */
export function scaleConfigOnError(branchId: string): ScaleConfigState {
  return cachedScaleConfig(branchId) ?? { config: SCALE_CONFIG_UNKNOWN, calibrated: false, unknown: true };
}

export const SCALE_CONFIG_UNKNOWN_MESSAGE =
  "No se pudo cargar cómo se leen las etiquetas de la balanza en esta sucursal. Hasta que vuelva la conexión, las etiquetas no se leen: buscá el producto y escribí los kilos del ticket.";

type Listener = (branchId: string, state: ScaleConfigState) => void;
const listeners = new Set<Listener>();

/** Solo después de que la base confirme el cambio. storage avisa a las otras pestañas. */
export function scaleConfigSaved(branchId: string, config: ScaleConfig | null) {
  const state = scaleConfigLoaded(branchId, config);
  for (const notify of listeners) notify(branchId, state);
}

export function watchScaleConfig(
  branchId: string,
  read: (branchId: string) => Promise<ScaleConfig | null>,
  apply: (state: ScaleConfigState, confirmed: boolean) => void,
  events: EventTarget | undefined = typeof window === "undefined" ? undefined : window
) {
  let revision = 0;
  const changed: Listener = (branch, state) => {
    if (branch !== branchId) return;
    revision++;
    apply(state, true);
  };
  const refresh = async () => {
    const request = ++revision;
    let config: ScaleConfig | null;
    try {
      config = await read(branchId);
    } catch {
      if (request === revision) apply(scaleConfigOnError(branchId), false);
      return;
    }
    if (request === revision) apply(scaleConfigLoaded(branchId, config), true);
  };
  const stored = (event: Event) => {
    if ((event as StorageEvent).key !== key(branchId)) return;
    const latest = cachedScaleConfig(branchId);
    if (latest) changed(branchId, latest);
    else void refresh();
  };
  listeners.add(changed);
  events?.addEventListener("storage", stored);
  events?.addEventListener("online", refresh);
  events?.addEventListener("focus", refresh);
  const cached = cachedScaleConfig(branchId);
  if (cached) apply(cached, false);
  void refresh();
  return () => {
    revision++;
    listeners.delete(changed);
    events?.removeEventListener("storage", stored);
    events?.removeEventListener("online", refresh);
    events?.removeEventListener("focus", refresh);
  };
}
