import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
// La lógica pura de la Edge Function whatsapp se prueba desde acá (el repo no corre tests de Deno).
import { errorText, extensionFor, messageText, parseWebhook, sendErrorText, validSignature } from "../../../../../supabase/functions/whatsapp/wa";

// Forma real del webhook de WhatsApp Cloud (documentación de Meta, "messages" webhook).
const payload = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "WABA_ID",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "5491100000000", phone_number_id: "1112223334445" },
            contacts: [{ profile: { name: "Marta Gómez" }, wa_id: "5491155551234" }],
            messages: [
              { from: "5491155551234", id: "wamid.A1", timestamp: "1764417600", type: "text", text: { body: "¿Tenés vacío hoy?" } },
              { from: "5491155551234", id: "wamid.A2", timestamp: "1764417660", type: "image", image: { id: "MEDIA", mime_type: "image/jpeg", caption: "este corte" } },
              { from: "5491155551234", id: "wamid.A3", timestamp: "1764417700", type: "audio", audio: { id: "MEDIA2" } }
            ]
          }
        },
        {
          field: "messages",
          value: {
            metadata: { phone_number_id: "1112223334445" },
            statuses: [
              { id: "wamid.OUT1", status: "delivered", timestamp: "1764417800", recipient_id: "5491155551234" },
              { id: "wamid.OUT2", status: "failed", timestamp: "1764417800", errors: [{ code: 131047, title: "Re-engagement message" }] }
            ]
          }
        }
      ]
    }
  ]
};

describe("webhook de WhatsApp", () => {
  it("lee mensajes con el nombre del contacto y la hora", () => {
    const { messages } = parseWebhook(payload);
    assert.equal(messages.length, 3);
    assert.deepEqual(messages[0], {
      phoneNumberId: "1112223334445",
      waId: "5491155551234",
      name: "Marta Gómez",
      id: "wamid.A1",
      kind: "text",
      body: "¿Tenés vacío hoy?",
      preview: "¿Tenés vacío hoy?",
      mediaId: null,
      mediaMime: null,
      at: new Date(1764417600 * 1000).toISOString()
    });
    // La foto: el epígrafe va en el mensaje, la lista dice "Mandó una foto", y trae el id para bajarla.
    assert.equal(messages[1].body, "este corte");
    assert.equal(messages[1].preview, "Mandó una foto: este corte");
    assert.equal(messages[1].mediaId, "MEDIA");
    assert.equal(messages[1].mediaMime, "image/jpeg");
    assert.equal(messages[2].body, "");
    assert.equal(messages[2].preview, "Mandó un audio");
    assert.equal(messages[2].mediaId, "MEDIA2");
  });

  it("lee los estados y explica el error de las 24 h", () => {
    const { statuses } = parseWebhook(payload);
    assert.deepEqual(statuses[0], { id: "wamid.OUT1", status: "delivered", error: null });
    assert.equal(statuses[1].status, "failed");
    assert.match(statuses[1].error!, /24 horas/);
  });

  it("ignora lo que no es de WhatsApp", () => {
    assert.deepEqual(parseWebhook({ object: "page", entry: [] }), { messages: [], statuses: [] });
    assert.deepEqual(parseWebhook(null), { messages: [], statuses: [] });
  });

  it("describe otros tipos de mensaje", () => {
    assert.equal(messageText({ type: "location", location: { name: "Casa", address: "Mitre 100" } }), "Mandó una ubicación: Casa, Mitre 100");
    assert.equal(messageText({ type: "reaction", reaction: { emoji: "👍" } }), "Reaccionó a un mensaje 👍");
    assert.equal(messageText({ type: "button", button: { text: "Sí" } }), "Sí");
  });
});

describe("firma de Meta", () => {
  const secret = "secreto-de-la-app";
  const body = JSON.stringify(payload);
  const good = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

  it("acepta la firma correcta", async () => {
    assert.equal(await validSignature(body, good, secret), true);
  });
  it("rechaza firma cambiada, cuerpo cambiado o sin firma", async () => {
    assert.equal(await validSignature(body, good.replace(/.$/, (c) => (c === "0" ? "1" : "0")), secret), false);
    assert.equal(await validSignature(body + " ", good, secret), false);
    assert.equal(await validSignature(body, null, secret), false);
    assert.equal(await validSignature(body, good, ""), false);
  });
});

describe("archivos", () => {
  it("extensión según el tipo", () => {
    assert.equal(extensionFor("image/jpeg"), "jpg");
    assert.equal(extensionFor("audio/ogg; codecs=opus"), "ogg");
    assert.equal(extensionFor("application/pdf"), "pdf");
    assert.equal(extensionFor(null), "bin");
  });
});

describe("errores al mandar", () => {
  it("en castellano", () => {
    assert.match(sendErrorText(400, JSON.stringify({ error: { code: 131047, message: "Re-engagement" } })), /24 horas/);
    assert.equal(sendErrorText(500, "no es json"), "WhatsApp no lo mandó (error 500).");
    assert.match(errorText(190, ""), /venció/);
  });
});
