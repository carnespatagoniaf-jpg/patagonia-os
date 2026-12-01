import { useEffect, useRef, useState } from "react";
import { canScanWithCamera, isScanField, scanBarcodeWithCamera, ScannerNotReadyError } from "../lib/native-app";

// Solo en la app de celular: cuando se toca un campo para escanear (Mostrador, Ingreso de stock, Inventario, códigos de barras…)
// aparece abajo "Escanear con la cámara". El código leído se escribe en ese campo y se aprieta Enter, igual que con la pistola,
// así cada pantalla funciona sin cambios.

function describe(input: HTMLInputElement) {
  return {
    tagName: input.tagName,
    type: input.type,
    readOnly: input.readOnly,
    disabled: input.disabled,
    dataset: { scan: input.dataset.scan },
    placeholder: input.placeholder,
    labelText: input.closest("label")?.textContent ?? undefined,
    ariaLabel: input.getAttribute("aria-label") ?? undefined,
    title: input.closest("label")?.getAttribute("title") ?? input.title
  };
}

function typeIntoInput(input: HTMLInputElement, value: string) {
  // El campo lo maneja React: hay que usar el setter nativo y avisar con "input" para que se entere.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  // Enter después de que React guardó el valor nuevo.
  window.setTimeout(() => {
    const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true } as KeyboardEventInit;
    input.dispatchEvent(new KeyboardEvent("keydown", opts));
    input.dispatchEvent(new KeyboardEvent("keyup", opts));
  }, 60);
}

export function NativeScanButton() {
  const [enabled] = useState(canScanWithCamera);
  const [target, setTarget] = useState<HTMLInputElement | null>(null);
  const [message, setMessage] = useState("");
  const scanning = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target;
      if (el instanceof HTMLInputElement && isScanField(describe(el))) setTarget(el);
    };
    const onFocusOut = () => {
      // Si el foco va al botón o a la cámara, el campo queda elegido.
      window.setTimeout(() => {
        if (scanning.current) return;
        const active = document.activeElement;
        if (!(active instanceof HTMLInputElement) || !isScanField(describe(active))) setTarget(null);
      }, 150);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [enabled]);

  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(() => setMessage(""), 4000);
    return () => window.clearTimeout(t);
  }, [message]);

  if (!enabled || (!target && !message)) return null;

  async function scan() {
    const input = target;
    if (!input || scanning.current) return;
    scanning.current = true;
    try {
      const code = await scanBarcodeWithCamera();
      if (code && input.isConnected) typeIntoInput(input, code);
    } catch (e) {
      setMessage(e instanceof ScannerNotReadyError ? e.message : "No se pudo abrir la cámara. Revisá el permiso de cámara de la app.");
    } finally {
      scanning.current = false;
    }
  }

  return (
    <div className="native-scan-bar" role="region" aria-label="Escanear con la cámara">
      {message && <div className="native-scan-message">{message}</div>}
      {target && (
        <button
          type="button"
          className="native-scan-button"
          // Que tocar el botón no le saque el foco al campo (si no, se cierra el teclado y se pierde el campo elegido).
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => void scan()}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
            <path d="M7 8v8M10 8v8M13 8v8M17 8v8" />
          </svg>
          Escanear con la cámara
        </button>
      )}
    </div>
  );
}
