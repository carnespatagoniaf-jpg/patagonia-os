// Ritmo del puente (auditoría del 02/12/2026, C-05): lógica pura, sin WhatsApp ni base, para poder probarla.
//
// WhatsApp bloquea más fácil los números que se comportan como robots: muchos mensajes seguidos, siempre al mismo
// ritmo, o reconexiones sin parar. Por eso el puente manda de a uno por número con un respiro al azar, con un tope por
// minuto, y si la conexión se corta espera cada vez más antes de volver a intentar.

/** Tope de mensajes por número en un minuto (lo que pase queda en cola para la vuelta siguiente). */
export const MAX_SENDS_PER_MINUTE = 15;
/** Respiro mínimo entre dos mensajes del mismo número, más un poco al azar. */
export const MIN_GAP_MS = 2500;
export const GAP_JITTER_MS = 2000;

export interface SendPace {
  /** Momentos (ms) de los mensajes del último minuto. */
  recent: number[];
  /** No antes de este momento (ms). */
  nextAt: number;
}

export const newPace = (): SendPace => ({ recent: [], nextAt: 0 });

/** ¿Puede mandar ahora este número? */
export function canSend(pace: SendPace, now: number): boolean {
  pace.recent = pace.recent.filter((t) => now - t < 60_000);
  return now >= pace.nextAt && pace.recent.length < MAX_SENDS_PER_MINUTE;
}

/** Anota un envío y fija cuándo puede ir el próximo. `random` entre 0 y 1 (Math.random en el puente). */
export function noteSend(pace: SendPace, now: number, random: number): void {
  pace.recent.push(now);
  pace.nextAt = now + MIN_GAP_MS + Math.round(Math.max(0, Math.min(1, random)) * GAP_JITTER_MS);
}

/** Espera antes de reconectar: 5 s, 10 s, 20 s... hasta 5 minutos, con hasta un 20 % más al azar. */
export function reconnectDelayMs(attempt: number, random: number): number {
  const base = Math.min(5_000 * 2 ** Math.max(0, attempt), 300_000);
  return Math.round(base * (1 + 0.2 * Math.max(0, Math.min(1, random))));
}

/** Cuánto vale el turno del puente en la base: si no lo renueva en este tiempo, otro puente puede tomarlo. */
export const LEASE_SECONDS = 45;
