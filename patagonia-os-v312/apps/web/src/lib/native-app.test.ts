import { test } from "node:test";
import assert from "node:assert/strict";
import { canScanWithCamera, isNativeApp, isScanField } from "./native-app";

const field = (extra: Partial<Parameters<typeof isScanField>[0]>) => ({ tagName: "INPUT", type: "text", ...extra });

test("reconoce los campos para escanear por su texto", () => {
  assert.equal(isScanField(field({ placeholder: "Escaneá o escribí el nombre / código del producto…" })), true);
  assert.equal(isScanField(field({ placeholder: "Código de barras, código o nombre" })), true);
  assert.equal(isScanField(field({ labelText: "Escaneá" })), true);
  assert.equal(isScanField(field({ ariaLabel: "Código de barras de la etiqueta" })), true);
  assert.equal(isScanField(field({ placeholder: "Nota (opcional): remito, proveedor…" })), false);
  assert.equal(isScanField(field({ labelText: "Motivo" })), false);
});

test("data-scan manda: lo prende o lo apaga", () => {
  assert.equal(isScanField(field({ dataset: { scan: "" } })), true);
  assert.equal(isScanField(field({ dataset: { scan: "off" }, placeholder: "Escaneá" })), false);
});

test("no ofrece la cámara en campos que no son de texto, de solo lectura o apagados", () => {
  assert.equal(isScanField(field({ type: "checkbox", labelText: "Código" })), false);
  assert.equal(isScanField(field({ type: "password", placeholder: "código" })), false);
  assert.equal(isScanField(field({ readOnly: true, placeholder: "Código" })), false);
  assert.equal(isScanField(field({ disabled: true, placeholder: "Código" })), false);
  assert.equal(isScanField({ tagName: "TEXTAREA", placeholder: "Código" }), false);
});

test("fuera de la app (web y PC) queda apagado", () => {
  assert.equal(isNativeApp(), false);
  assert.equal(canScanWithCamera(), false);
});
