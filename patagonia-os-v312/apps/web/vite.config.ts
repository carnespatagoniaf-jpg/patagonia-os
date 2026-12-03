import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Qué versión de la web tenía el cliente cuando mandó un diagnóstico a soporte (auditoría de balanzas 28/10).
const APP_BUILD = new Date().toISOString();

export default defineConfig({
  plugins: [
    react(),
    // version.json con la misma versión: la web abierta lo consulta y avisa cuando hay una nueva publicada
    // (auditoría 29/10/2026: una PC seguía con una pestaña de antes del 28/10, dando errores).
    {
      name: "patagonia-version-json",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: APP_BUILD }) });
      },
      // sw.js (caja sin internet) lleva la versión del build: cada publicación borra las copias viejas (auditoría 02/12, A-01).
      writeBundle(options) {
        const sw = join(options.dir ?? "dist", "sw.js");
        if (existsSync(sw)) writeFileSync(sw, readFileSync(sw, "utf8").replaceAll("__SW_BUILD__", APP_BUILD));
      }
    }
  ],
  define: { __APP_BUILD__: JSON.stringify(APP_BUILD) },
  server: { port: 5173 }
});
