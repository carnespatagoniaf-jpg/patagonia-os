import React from "react";
import ReactDOM from "react-dom/client";
import * as Sentry from "@sentry/react";
import App from "./App";
import { NativeScanButton } from "./components/NativeScanButton";
import { AuthProvider } from "./features/auth/AuthProvider";
import "./styles.css";
import { installSerialTabResponder } from "./features/inventory/kretz/serial-tabs";
import { installTableLabels } from "./lib/table-labels";
import { registerOfflineCajaIfEnabled } from "./lib/offline-caja";

const sentryDsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    environment: import.meta.env.MODE,
    // Tiempos reales de cada local (Sentry → Performance): carga de la página
    // y cada pedido a Supabase, más "Mostrador: cobrar" (Sale.tsx). Una
    // muestra alcanza para ver qué está lento sin gastar la cuota.
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: 0.2
  });
}

function ErrorFallback() {
  return (
    <div className="login-card" style={{ maxWidth: 420, margin: "80px auto", textAlign: "center" }}>
      <p className="eyebrow">PATAGONIA OS</p>
      <h1>Ocurrió un error</h1>
      <p className="muted">Ya quedó registrado. Probá recargar la página.</p>
      <button style={{ marginTop: 16 }} onClick={() => window.location.reload()}>Recargar</button>
    </div>
  );
}

// Cada pestaña avisa si tiene la balanza tomada y la suelta si "Probar todo" lo pide.
installSerialTabResponder();
// En el celular las tablas se ven como tarjetas: cada dato con el nombre de su columna.
installTableLabels();
// Caja sin internet (Supermercado, etapa 5a): solo en las PC que lo prendieron.
registerOfflineCajaIfEnabled();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Sentry.ErrorBoundary fallback={<ErrorFallback />}>
      <AuthProvider>
        <App />
        <NativeScanButton />
      </AuthProvider>
    </Sentry.ErrorBoundary>
  </React.StrictMode>
);
