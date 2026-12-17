import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, MessageCircle, Video } from "lucide-react";
import { listDemoMeetings, markDemoSeen } from "./admin-service";
import { dayLabel, meetingDay, meetingTime, reminderMessage, splitMeetings, type DemoMeeting } from "./meetings";
import { whatsappLink } from "./sales-pipeline";

const STAGE_LABEL: Record<string, string> = { contacto: "Por ver", demo: "Ya vio la demo", alta: "Ya es cliente", perdido: "Perdido" };

/**
 * Pestaña "Reuniones": las demos que los interesados agendan solos en la página de Google (migraciones 276 y 283).
 * Próximas por día, las que pasaron sin marcar y las canceladas.
 */
export function AdminMeetings({ onChanged }: { onChanged?: () => void }) {
  const [meetings, setMeetings] = useState<DemoMeeting[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async () => {
    try {
      setMeetings(await listDemoMeetings());
      setNow(new Date());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    // Las reservas llegan cada 5 minutos desde Google: se refresca sola.
    const t = window.setInterval(() => void load(), 5 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [load]);

  const sections = useMemo(() => splitMeetings(meetings ?? [], now), [meetings, now]);
  const today = meetingDay(now.toISOString());

  async function seen(m: DemoMeeting) {
    setBusyId(m.leadId);
    try {
      await markDemoSeen(m.leadId);
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  function renderMeeting(m: DemoMeeting, kind: "upcoming" | "past" | "cancelled") {
    const wa = whatsappLink(m.phone, reminderMessage(m, today));
    const chips = [
      m.city,
      m.branches ? `${m.branches} ${m.branches === "1" ? "local" : "locales"}` : null,
      m.scale ? `Balanza: ${m.scale}` : null,
      m.currentSystem ? `Usa: ${m.currentSystem}` : null
    ].filter(Boolean) as string[];
    const canMark = m.stage === "contacto" || m.stage === "perdido";
    return (
      <article key={m.leadId} className={`admin-card meeting-card${kind === "cancelled" ? " admin-card-off" : ""}`}>
        <div className="meeting-top">
          <span className="meeting-time">
            {kind === "upcoming" ? meetingTime(m.demoAt) : `${dayLabel(meetingDay(m.demoAt), today)} ${meetingTime(m.demoAt)}`}
          </span>
          <span className={`meeting-stage meeting-stage-${m.stage}`}>{kind === "cancelled" ? "Canceló" : STAGE_LABEL[m.stage] ?? m.stage}</span>
        </div>
        <header className="admin-card-head">
          <h3>{m.businessName}</h3>
          <span className="muted" style={{ fontSize: 13 }}>
            {[m.contactName, m.phone, m.email].filter(Boolean).join(" · ") || "Sin datos de contacto"}
          </span>
        </header>
        {chips.length > 0 && <div className="admin-chips">{chips.map((c) => <span key={c}>{c}</span>)}</div>}
        {m.note && <p className="sales-message" style={{ margin: 0 }}>{m.note}</p>}
        <div className="admin-actions">
          {kind === "upcoming" && m.meetLink && (
            <a className="sales-wa-button meeting-meet" href={m.meetLink} target="_blank" rel="noreferrer"><Video size={14} /> Entrar al Meet</a>
          )}
          {kind !== "past" && wa && (
            <a className="sales-wa-button" href={wa} target="_blank" rel="noreferrer">
              <MessageCircle size={14} /> {kind === "cancelled" ? "Escribirle" : "Recordar por WhatsApp"}
            </a>
          )}
          {kind === "past" && wa && (
            <a className="sales-wa-button" href={whatsappLink(m.phone, `Hola${m.contactName ? ` ${m.contactName.split(" ")[0]}` : ""}! ¿Qué te pareció el sistema?`) ?? wa} target="_blank" rel="noreferrer">
              <MessageCircle size={14} /> Escribirle
            </a>
          )}
          {kind !== "cancelled" && canMark && (
            <button className="secondary" disabled={busyId === m.leadId} onClick={() => void seen(m)}>
              <CheckCircle2 size={14} /> {busyId === m.leadId ? "…" : "Ya vio la demo"}
            </button>
          )}
        </div>
      </article>
    );
  }

  if (meetings === null && !error) return <p className="muted">Cargando reuniones…</p>;

  const empty = sections.upcoming.length === 0 && sections.toConfirm.length === 0 && sections.cancelled.length === 0;

  return (
    <div className="meetings">
      {error && <p className="admin-mp-badge admin-mp-badge-bad">{error}</p>}

      <h2 className="admin-group-title">Próximas <span>{sections.upcoming.reduce((s, d) => s + d.meetings.length, 0)}</span></h2>
      {sections.upcoming.length === 0 && (
        <p className="muted">{empty ? "Todavía no agendó nadie. Las reservas de la página de Google aparecen acá solas (cada 5 minutos)." : "No hay reuniones por delante."}</p>
      )}
      {sections.upcoming.map((d) => (
        <section key={d.day} className="meeting-day">
          <h3 className="meeting-day-title">{d.label}</h3>
          <div className="admin-grid">{d.meetings.map((m) => renderMeeting(m, "upcoming"))}</div>
        </section>
      ))}

      {sections.toConfirm.length > 0 && (
        <>
          <h2 className="admin-group-title">Pasaron, sin marcar <span>{sections.toConfirm.length}</span></h2>
          <p className="muted" style={{ margin: 0 }}>¿La vio? Marcalo y pasa a la etapa Demo en Ventas.</p>
          <div className="admin-grid">{sections.toConfirm.map((m) => renderMeeting(m, "past"))}</div>
        </>
      )}

      {sections.cancelled.length > 0 && (
        <details className="meeting-cancelled">
          <summary className="admin-group-title">Canceladas <span>{sections.cancelled.length}</span></summary>
          <div className="admin-grid">{sections.cancelled.map((m) => renderMeeting(m, "cancelled"))}</div>
        </details>
      )}
    </div>
  );
}
