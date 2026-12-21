import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
export default defineConfig({
  root: fileURLToPath(new URL("./fixtures", import.meta.url)),
  plugins: [react()],
  optimizeDeps: { entries: ["retail-price.html"], include: ["react", "react-dom/client"] },
  server: { host: "127.0.0.1", port: 5197, strictPort: true, fs: { allow: [fileURLToPath(new URL("../../", import.meta.url))] } }
});
