// Pestaña "Reuniones" del panel: las demos que los interesados agendan solos en la página de Google
// (migraciones 276 y 283). Lógica pura, con pruebas en meetings.test.ts.

import type { LeadStage } from "./sales-pipeline";

export interface DemoMeeting {
  leadId: string;
  businessName: string;
  contactName: string | null;
  phone: string | null;
  city: string | null;
  stage: LeadStage;
  companyId: string | null;
  /** ISO con zona. */
  demoAt: string;
  meetLink: string | null;
  email: string | null;
  branches: string | null;
  scale: string | null;
  currentSystem: string | null;
  cancelledAt: string | null;
  note: string | null;
}

export interface MeetingDay {
  /** YYYY-MM-DD en hora de Argentina. */
  day: string;
  label: string;
  meetings: DemoMeeting[];
}

export interface MeetingSections {
  /** Próximas (y la que está en curso), agrupadas por día. */
  upcoming: MeetingDay[];
  /** Ya pasaron y todavía no se marcó si la vio. */
  toConfirm: DemoMeeting[];
  /** Canceladas en los últimos 30 días. */
  cancelled: DemoMeeting[];
}

const TZ = "America/Argentina/Buenos_Aires";
const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
/** Una reunión sigue en "próximas" hasta 45 minutos después de empezar. */
const IN_PROGRESS_MS = 45 * 60 * 1000;

function parts(iso: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** "10:00" en hora de Argentina. */
export function meetingTime(iso: string): string {
  return parts(iso).time;
}

/** YYYY-MM-DD en hora de Argentina. */
export function meetingDay(iso: string): string {
  return parts(iso).day;
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "Hoy", "Mañana" o "lun 07/12". */
export function dayLabel(day: string, today: string): string {
  if (day === today) return "Hoy";
  if (day === addDays(today, 1)) return "Mañana";
  const d = new Date(`${day}T12:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

export function splitMeetings(meetings: DemoMeeting[], now: Date): MeetingSections {
  const nowMs = now.getTime();
  const today = meetingDay(now.toISOString());
  const sorted = [...meetings].sort((a, b) => a.demoAt.localeCompare(b.demoAt));
  const upcoming: MeetingDay[] = [];
  const toConfirm: DemoMeeting[] = [];
  const cancelled: DemoMeeting[] = [];

  for (const m of sorted) {
    const at = new Date(m.demoAt).getTime();
    if (m.cancelledAt) {
      if (nowMs - new Date(m.cancelledAt).getTime() <= 30 * 24 * 3600 * 1000) cancelled.push(m);
      continue;
    }
    if (at + IN_PROGRESS_MS >= nowMs) {
      const day = meetingDay(m.demoAt);
      const last = upcoming[upcoming.length - 1];
      if (last && last.day === day) last.meetings.push(m);
      else upcoming.push({ day, label: dayLabel(day, today), meetings: [m] });
    } else if (m.stage === "contacto" || m.stage === "perdido") {
      toConfirm.push(m);
    }
  }
  toConfirm.reverse();
  cancelled.reverse();
  return { upcoming, toConfirm, cancelled };
}

/** Mensaje de WhatsApp para recordarle la reunión. */
export function reminderMessage(m: DemoMeeting, today: string): string {
  const day = meetingDay(m.demoAt);
  const when = day === today ? "hoy" : day === addDays(today, 1) ? "mañana" : `el ${dayLabel(day, today)}`;
  const hi = m.contactName ? `Hola ${m.contactName.split(" ")[0]}!` : "Hola!";
  const meet = m.meetLink ? ` Te dejo el link de Meet: ${m.meetLink}` : "";
  return `${hi} Te recuerdo la demo de Patagonia System ${when} a las ${meetingTime(m.demoAt)}.${meet}`;
}
