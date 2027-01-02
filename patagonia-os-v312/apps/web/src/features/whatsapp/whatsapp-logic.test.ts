import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Product } from "@patagonia/domain";
import { buildPriceList, contactName, contactsVcf, formatPhone, matchesContact, splitMessage, UNREAD_LIVE_MS, UNREAD_NO_CHATS_MS, UNREAD_POLL_MS, unreadPollMs, windowHoursLeft, windowLabel } from "./whatsapp-logic";

function product(p: Partial<Product> & Pick<Product, "id" | "name">): Product {
  return { code: p.id, unit: "kg", cost: 1000, priceRetail: 10000, stock: 5, minStock: 0, active: true, ...p } as Product;
}

const categories = [
  { id: "vaca", name: "Vaca", sortOrder: 1 },
  { id: "pollo", name: "Pollo", sortOrder: 2 }
];

describe("lista de precios para WhatsApp", () => {
  const products = [
    product({ id: "1", name: "Vacío", priceRetail: 14900, categoryId: "vaca" }),
    product({ id: "2", name: "Asado", priceRetail: 12500, categoryId: "vaca" }),
    product({ id: "3", name: "Pollo entero", priceRetail: 4300, categoryId: "pollo" }),
    product({ id: "4", name: "Carbón 4 kg", unit: "unit", priceRetail: 6250.5 }),
    product({ id: "5", name: "Sin precio", priceRetail: 0, categoryId: "vaca" }),
    product({ id: "6", name: "Dado de baja", active: false, categoryId: "vaca" }),
    product({ id: "7", name: "Nalga", priceRetail: 15200, categoryId: "vaca", listPrices: { zona: { price: 15800, manual: true } } })
  ];

  it("arma bloques por categoría, en orden, sin los inactivos ni los sin precio", () => {
    const text = buildPriceList(products, categories, { businessName: "Carnes Patagonia", dateLabel: "29/11/2026", categoryIds: null, listId: null });
    assert.equal(
      text,
      [
        "*Lista de precios · Carnes Patagonia*",
        "_Precios del 29/11/2026_",
        "",
        "*Vaca*",
        "Asado: $ 12.500 el kg",
        "Nalga: $ 15.200 el kg",
        "Vacío: $ 14.900 el kg",
        "",
        "*Pollo*",
        "Pollo entero: $ 4.300 el kg",
        "",
        "*Otros*",
        "Carbón 4 kg: $ 6.250,5 c/u"
      ].join("\n")
    );
  });

  it("usa el precio de la zona del local, como Mostrador", () => {
    const text = buildPriceList(products, categories, { businessName: "X", dateLabel: "hoy", categoryIds: new Set(["vaca"]), listId: "zona" });
    assert.match(text, /Nalga: \$ 15\.800 el kg/);
    assert.doesNotMatch(text, /Pollo/);
  });

  it("una sola categoría no repite el título", () => {
    const text = buildPriceList(products, categories, { businessName: "X", dateLabel: "hoy", categoryIds: new Set(["pollo"]), listId: null });
    assert.equal(text, "*Lista de precios · X*\n_Precios del hoy_\n\n*Pollo*\nPollo entero: $ 4.300 el kg");
  });
});

describe("partir mensajes largos", () => {
  it("corta en saltos de línea y nunca pasa el máximo", () => {
    const text = Array.from({ length: 300 }, (_, i) => `Producto número ${i}: $ 10.000 el kg`).join("\n");
    const parts = splitMessage(text, 1000);
    assert.ok(parts.length > 1);
    for (const p of parts) assert.ok(p.length <= 1000);
    assert.equal(parts.join("\n"), text);
  });

  it("un texto corto queda en un mensaje", () => {
    assert.deepEqual(splitMessage("hola\nchau"), ["hola\nchau"]);
  });

  it("una línea más larga que el máximo se corta", () => {
    const parts = splitMessage("x".repeat(25), 10);
    assert.deepEqual(parts, ["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
  });
});

describe("ventana de 24 horas", () => {
  const now = new Date("2026-11-29T12:00:00Z");
  it("cuenta lo que queda", () => {
    assert.equal(Math.round(windowHoursLeft("2026-11-29T02:00:00Z", now)!), 14);
    assert.equal(windowLabel("2026-11-29T02:00:00Z", now), "Quedan 14 h para contestar");
    assert.equal(windowLabel("2026-11-28T12:30:00Z", now), "Quedan 30 min para contestar");
  });
  it("cerrada pasadas las 24 h o sin mensajes del cliente", () => {
    assert.equal(windowHoursLeft("2026-11-28T11:00:00Z", now), null);
    assert.equal(windowHoursLeft(null, now), null);
    assert.equal(windowLabel(null, now), "Pasaron más de 24 h desde su último mensaje");
  });
});

describe("teléfonos", () => {
  it("formatea celulares argentinos", () => {
    assert.equal(formatPhone("5491155551234"), "+54 9 11 5555-1234");
    assert.equal(formatPhone("5492994441111"), "+54 9 299444-1111");
    assert.equal(formatPhone("34600111222"), "+34600111222");
  });
});

describe("base de contactos", () => {
  const marta = { waId: "5491155551234", profileName: "Marta G", savedName: "Marta (sábados)", notes: "Pide vacío; paga, en efectivo" };
  const sinNombre = { waId: "5492994441111", profileName: null, savedName: null };

  it("nombre: el guardado, el de WhatsApp o el teléfono", () => {
    assert.equal(contactName(marta), "Marta (sábados)");
    assert.equal(contactName({ ...marta, savedName: " " }), "Marta G");
    assert.equal(contactName(sinNombre), "+54 9 299444-1111");
  });

  it("archivo para el celular", () => {
    const vcf = contactsVcf([marta, sinNombre]);
    assert.equal(
      vcf,
      [
        "BEGIN:VCARD", "VERSION:3.0", "FN:Marta (sábados)", "TEL;TYPE=CELL:+5491155551234", "NOTE:Pide vacío\\; paga\\, en efectivo", "END:VCARD",
        "BEGIN:VCARD", "VERSION:3.0", "FN:+54 9 299444-1111", "TEL;TYPE=CELL:+5492994441111", "END:VCARD"
      ].join("\r\n")
    );
  });

  it("buscar", () => {
    assert.ok(matchesContact(marta, "vacío"));
    assert.ok(matchesContact(marta, "marta g"));
    assert.ok(matchesContact(marta, "5555"));
    assert.ok(!matchesContact(sinNombre, "marta"));
    assert.ok(!matchesContact(sinNombre, "54"));
  });
});

describe("unreadPollMs", () => {
  it("sin chats casi no pregunta, con tiempo real pregunta poco y sin tiempo real cada 30 s", () => {
    assert.equal(unreadPollMs(false, false), UNREAD_NO_CHATS_MS);
    assert.equal(unreadPollMs(false, true), UNREAD_NO_CHATS_MS);
    assert.equal(unreadPollMs(true, true), UNREAD_LIVE_MS);
    assert.equal(unreadPollMs(true, false), UNREAD_POLL_MS);
    assert.ok(UNREAD_POLL_MS >= 30_000, "nunca más seguido que cada 30 s");
  });
});
