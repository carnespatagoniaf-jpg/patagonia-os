// Báscula (balanza de plataforma) para la venta a cuenta corriente: lo que manda el indicador por el cable.
// Lógica pura, sin Web Serial, para poder probarla.
//
// Los indicadores de báscula (Systel, Kretz, Hook, Moretti, Toledo, A&D, genéricos chinos) casi todos mandan el
// peso como texto, una línea por lectura, en modo continuo o cuando se les pide. Formatos reales que se leen:
//   "ST,GS,+0012.50kg"   "US,GS,+0012.48kg"   (A&D, chinos: ST = estable, US = moviéndose)
//   "   125.5 kg"        "W:  125.50 kg"       "+000125.5"
//   "  1250 g"           (en gramos: se pasa a kilos)
// Se toma la ÚLTIMA línea completa con un número (la más nueva). Sin unidad se asume kilos.

export interface PlatformReading {
  weightKg: number;
  /** true = estable, false = moviéndose, null = el indicador no lo dice. */
  stable: boolean | null;
  /** La línea de la que salió el peso. */
  line: string;
}

/** Tope de una báscula de plataforma común. Más que esto es ruido o velocidad mal puesta. */
export const MAX_PLATFORM_KG = 5000;

function cleanLine(line: string): string {
  return line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
}

/** Lee el peso de una línea. null si no tiene un peso válido. */
export function parsePlatformLine(raw: string): PlatformReading | null {
  const line = cleanLine(raw);
  if (!line) return null;
  // Número con signo opcional (con espacios entre el signo y los dígitos) y unidad opcional.
  const matches = [...line.matchAll(/([+-]?)\s*(\d+(?:[.,]\d+)?)\s*(kg|g|lb)?\b/gi)];
  if (matches.length === 0) return null;
  // Si hay unidad, manda el número que la tiene; si no, el último número de la línea.
  const m = matches.find((x) => x[3]) ?? matches[matches.length - 1];
  const unit = (m[3] ?? "kg").toLowerCase();
  if (unit === "lb") return null;
  let value = Number(m[2].replace(",", "."));
  if (!Number.isFinite(value)) return null;
  if (m[1] === "-") value = -value;
  const weightKg = Math.round((unit === "g" ? value / 1000 : value) * 1000) / 1000;
  if (weightKg < 0 || weightKg > MAX_PLATFORM_KG) return null;
  const upper = line.toUpperCase();
  const stable = /\b(US|MO|M)\b|MOTION/.test(upper) ? false : /\bST\b|STABLE/.test(upper) ? true : null;
  return { weightKg, stable, line };
}

/** De todo lo recibido, la última línea completa (terminada en Enter) con peso. Si no hay ninguna terminada, null. */
export function parsePlatformText(text: string): PlatformReading | null {
  const parts = text.split(/\r\n|\r|\n|\u0003/);
  // La última parte puede estar cortada a la mitad: solo cuenta si el texto terminó con un fin de línea.
  const complete = /(\r|\n|\u0003)$/.test(text) ? parts : parts.slice(0, -1);
  for (let i = complete.length - 1; i >= 0; i--) {
    const reading = parsePlatformLine(complete[i]);
    if (reading) return reading;
  }
  return null;
}
