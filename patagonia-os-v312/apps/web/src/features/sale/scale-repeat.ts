/**
 * Papel de la balanza escaneado dos veces (Kretz: etiquetas y tickets de TOTAL; las Systel "artículos + TOTAL" ya lo
 * controla el servidor, migración 119). Ver docs/BALANZAS_DIAGNOSTICO_2026-10-19.md §5.
 *
 * Dueño 09/12: no se pregunta más. Dos clientes llevan exactamente lo mismo (mismo producto y mismos gramos, o el
 * mismo total) muy seguido, y la pregunta frenaba la caja: un papel repetido se suma directo.
 */

export interface ChargedHit {
  /** null = se sabe que se cobró pero no a qué hora. */
  createdAt: string | null;
  amount: number;
  by: string | null;
}

/** Clave con la que se guarda el primer renglón de un TOTAL detallado (ticket-detail.ts): sirve para buscarlo cobrado. */
export function detailedTotalKey(totalKey: string): string {
  return `${totalKey}#1`;
}
