import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dayLabel, meetingTime, reminderMessage, splitMeetings, type DemoMeeting } from "./meetings";

function m(over: Partial<DemoMeeting>): DemoMeeting {
  return {
    leadId: "l", businessName: "Carnicería", contactName: "Juan Pérez", phone: "1155550000", city: null, stage: "contacto", companyId: null,
    demoAt: "2026-12-07T13:00:00Z", meetLink: "https://meet.google.com/abc", email: null, branches: null, scale: null, currentSystem: null,
    cancelledAt: null, note: null, ...over
  };
}

// 03/12/2026 17:00 en Argentina.
const NOW = new Date("2026-12-03T20:00:00Z");

describe("meetings", () => {
  it("muestra la hora y el día en hora de Argentina", () => {
    assert.equal(meetingTime("2026-12-07T13:00:00Z"), "10:00");
    assert.equal(dayLabel("2026-12-03", "2026-12-03"), "Hoy");
    assert.equal(dayLabel("2026-12-04", "2026-12-03"), "Mañana");
    assert.equal(dayLabel("2026-12-07", "2026-12-03"), "lun 07/12");
  });

  it("agrupa las próximas por día y deja en curso la que empezó hace poco", () => {
    const s = splitMeetings([
      m({ leadId: "b", demoAt: "2026-12-07T19:00:00Z" }),
      m({ leadId: "a", demoAt: "2026-12-07T13:00:00Z" }),
      m({ leadId: "curso", demoAt: "2026-12-03T19:30:00Z" }),
      // 2:00 de la madrugada del 04 en Argentina es el 04, no el 03.
      m({ leadId: "noche", demoAt: "2026-12-04T05:00:00Z" })
    ], NOW);
    assert.deepEqual(s.upcoming.map((d) => [d.label, d.meetings.map((x) => x.leadId)]), [
      ["Hoy", ["curso"]],
      ["Mañana", ["noche"]],
      ["lun 07/12", ["a", "b"]]
    ]);
  });

  it("las pasadas sin marcar quedan para confirmar; las que ya vio o son clientes no", () => {
    const s = splitMeetings([
      m({ leadId: "vieja", demoAt: "2026-12-01T13:00:00Z" }),
      m({ leadId: "vio", demoAt: "2026-12-02T13:00:00Z", stage: "demo" }),
      m({ leadId: "cliente", demoAt: "2026-12-02T13:00:00Z", stage: "alta" }),
      m({ leadId: "hace-una-hora", demoAt: "2026-12-03T18:30:00Z" })
    ], NOW);
    assert.deepEqual(s.upcoming, []);
    assert.deepEqual(s.toConfirm.map((x) => x.leadId), ["hace-una-hora", "vieja"]);
  });

  it("las canceladas van aparte y solo las del último mes", () => {
    const s = splitMeetings([
      m({ leadId: "c1", cancelledAt: "2026-12-02T10:00:00Z" }),
      m({ leadId: "c2", cancelledAt: "2026-10-01T10:00:00Z" })
    ], NOW);
    assert.deepEqual(s.upcoming, []);
    assert.deepEqual(s.cancelled.map((x) => x.leadId), ["c1"]);
  });

  it("arma el recordatorio con nombre, día, hora y Meet", () => {
    assert.equal(reminderMessage(m({}), "2026-12-03"), "Hola Juan! Te recuerdo la demo de Patagonia System el lun 07/12 a las 10:00. Te dejo el link de Meet: https://meet.google.com/abc");
    assert.equal(reminderMessage(m({ contactName: null, meetLink: null, demoAt: "2026-12-04T13:00:00Z" }), "2026-12-03"), "Hola! Te recuerdo la demo de Patagonia System mañana a las 10:00.");
  });
});
