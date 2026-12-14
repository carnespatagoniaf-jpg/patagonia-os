import { test } from "node:test";
import assert from "node:assert/strict";
import { kretzOfferLink } from "./kretz-offer";

test("el link de la balanza Kretz va al WhatsApp de ventas con el pedido", () => {
  assert.equal(kretzOfferLink(), "https://wa.me/5491127871634?text=Hola!%20Quiero%20consultar%20por%20una%20balanza%20Kretz%20con%20etiqueta.");
});

test("si sabemos el negocio, va en el mensaje", () => {
  assert.match(kretzOfferLink("  Don Raúl "), /para%20Don%20Ra%C3%BAl\.$/);
  assert.doesNotMatch(kretzOfferLink("   "), /para/);
});
