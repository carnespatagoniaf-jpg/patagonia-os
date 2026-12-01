import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatIdentity, extensionFor, ignoredJid, jidDigits, parseMessage, sendJid, timestampIso } from "./parse";

describe("qué trae cada mensaje", () => {
  it("texto común y texto con vista previa", () => {
    assert.deepEqual(parseMessage({ conversation: "¿Tenés vacío?" }), { kind: "text", body: "¿Tenés vacío?", preview: "¿Tenés vacío?", mediaMime: null, hasMedia: false });
    assert.equal(parseMessage({ extendedTextMessage: { text: "mirá https://x.com" } })?.body, "mirá https://x.com");
  });

  it("foto con epígrafe, audio de voz y documento", () => {
    assert.deepEqual(parseMessage({ imageMessage: { caption: "este corte", mimetype: "image/jpeg" } }), {
      kind: "image", body: "este corte", preview: "Mandó una foto: este corte", mediaMime: "image/jpeg", hasMedia: true
    });
    const voz = parseMessage({ audioMessage: { ptt: true, mimetype: "audio/ogg; codecs=opus" } });
    assert.equal(voz?.kind, "voice");
    assert.equal(voz?.preview, "Mandó un audio");
    const pdf = parseMessage({ documentWithCaptionMessage: { message: { documentMessage: { fileName: "lista.pdf", mimetype: "application/pdf" } } } });
    assert.equal(pdf?.kind, "document");
    assert.equal(pdf?.body, "lista.pdf");
  });

  it("mensajes temporales y de ver una vez", () => {
    assert.equal(parseMessage({ ephemeralMessage: { message: { conversation: "hola" } } })?.body, "hola");
    assert.equal(parseMessage({ viewOnceMessageV2: { message: { imageMessage: { mimetype: "image/jpeg" } } } })?.kind, "image");
  });

  it("ubicación, reacción y lo que no se muestra", () => {
    assert.equal(parseMessage({ locationMessage: { name: "Casa", address: "Mitre 100" } })?.preview, "Mandó una ubicación: Casa, Mitre 100");
    assert.equal(parseMessage({ reactionMessage: { text: "👍" } })?.preview, "Reaccionó a un mensaje 👍");
    assert.equal(parseMessage({ reactionMessage: { text: "" } }), null);
    assert.equal(parseMessage({ protocolMessage: { type: 0 } }), null);
    assert.equal(parseMessage(null), null);
  });
});

describe("de quién es el chat", () => {
  it("teléfono directo", () => {
    assert.deepEqual(chatIdentity({ remoteJid: "5491155551234@s.whatsapp.net" }), { waId: "5491155551234", jid: "5491155551234@s.whatsapp.net" });
  });
  it("@lid con el teléfono aparte", () => {
    assert.deepEqual(chatIdentity({ remoteJid: "123456789012345@lid", remoteJidAlt: "5491155551234@s.whatsapp.net" }), {
      waId: "5491155551234", jid: "123456789012345@lid"
    });
    assert.deepEqual(chatIdentity({ remoteJid: "123456789012345@lid" }, "5491166667777@s.whatsapp.net"), {
      waId: "5491166667777", jid: "123456789012345@lid"
    });
  });
  it("grupos, estados y canales no", () => {
    assert.equal(chatIdentity({ remoteJid: "120363000000000000@g.us" }), null);
    assert.equal(chatIdentity({ remoteJid: "status@broadcast" }), null);
    assert.ok(ignoredJid("123@newsletter"));
  });
  it("a dónde mandar", () => {
    assert.equal(sendJid("123456789012345@lid", "5491155551234"), "123456789012345@lid");
    assert.equal(sendJid(null, "5491155551234"), "5491155551234@s.whatsapp.net");
    assert.equal(jidDigits("5491155551234:12@s.whatsapp.net"), "5491155551234");
  });
});

describe("varios", () => {
  it("extensión y hora", () => {
    assert.equal(extensionFor("audio/ogg; codecs=opus"), "ogg");
    assert.equal(extensionFor(null), "bin");
    assert.equal(timestampIso(1764417600), new Date(1764417600 * 1000).toISOString());
    assert.equal(timestampIso({ toNumber: () => 1764417600 }), new Date(1764417600 * 1000).toISOString());
  });
});
