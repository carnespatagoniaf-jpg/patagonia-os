// Ejecutar desde patagonia-os-v312: node tests/e2e/scale-ticket-pilot.local.mjs
// Vite efímero, Supabase enteramente interceptado, sin configuración ni datos reales.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";

const BAR = "2000050215186";
const KRETZ = "2200501070009";
const SYSTEL = "2300050215187";
const item = (id) => ({ code: 5, name: "PLU 5", saleType: "P", prices: [10000], eanType: null, eanConfig: null, kind: "product", productId: id });
const profile = (key, name, brand, weighed, id, decimals = 0) => ({
  key, name, brand, family: brand.toLowerCase(), model: null, weighed: null, unit: null, total: null,
  decimals, generics: [], items: [item(id)],
  pilot: { revision: 1, verifiedRevision: 1, weighed, unit: null, total: null, decimals, totalMode: "items", samples: {} },
});
const snapshot = {
  centro: { enabled: true, profiles: [
    profile("aura", "Kretz Aura", "Kretz", "22PPPIIIIIII", "a", 2),
    profile("systel", "Systel Cuora", "Systel", "23PPPPCCCCCC", "b"),
    profile("corta", "Kretz Corta", "Kretz", "20PPPPCCCCII", "a", 0),
    profile("larga", "Systel Larga", "Systel", "20PPPPCCCCCC", "b"),
  ] },
  norte: { enabled: false, profiles: [] },
  este: { enabled: true, profiles: [] },
};
const fixtureScript = `
import React, { useState } from "/@id/react";
import { createRoot } from "/@id/react-dom/client";
import { useScalePapers } from "/src/features/sale/useScalePapers.ts";
const h = React.createElement;
const products = [{id:"a", code:"1", name:"Asado", unit:"kg", priceRetail:10000}, {id:"b", code:"2", name:"Vacío", unit:"kg", priceRetail:14000}];
function Fixture() {
  const [cart, setCart] = useState([]);
  const [branch, setBranch] = useState("centro");
  const [msg, setMessage] = useState("");
  const [result, setResult] = useState("");
  const p = useScalePapers({enabled:true, branchId:branch, pilotScope:{company:"comercio",branch,user:"cajero"},shiftId:"turno",cart,products,setCart,setMessage});
  return h("div", {},
    ...["centro","norte","este"].map((b) => h("button", {key:b, onClick:()=>setBranch(b)}, b)),
    ...["${BAR}","${KRETZ}","${SYSTEL}"].map((raw) => h("button", {key:raw, onClick:()=>setResult(p.handleScan(raw)?"consumido":"lector-anterior")}, raw)),
    h("button", {onClick:()=>{p.reset();setCart([]);setMessage("");}}, "vaciar"),
    h("div", {id:"status"}, p.pilot?"piloto":"otro"),
    h("div", {id:"resultado"}, result),
    h("div", {id:"mensaje"}, msg),
    h("div", {id:"carrito"}, JSON.stringify(cart.map((l)=>[l.productId,l.quantity]))),
    p.picker && h("section", {id:"selector"},
      ...p.picker.choices.map((c)=>h("button",{key:c.setup.profile.scaleKey,onClick:()=>{p.confirmPilotChoice(c.setup.profile.scaleKey);p.confirmPilotChoice(c.setup.profile.scaleKey);}},c.setup.name)),
      h("button", {onClick:p.cancelPilotChoice},"cancelar")));
}
createRoot(document.getElementById("fixture")).render(h(Fixture));
`;
const server = await createServer({
  configFile: false, envFile: false, root: resolve("apps/web"),
  optimizeDeps: { entries: [], include: ["react", "react-dom/client", "@supabase/supabase-js"] },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("http://127.0.0.1:61916"),
    "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("ficticia") },
  server: { host: "127.0.0.1", port: 0, fs: { strict: false } },
  plugins: [{ name: "pilot-fixture",
    configureServer(vite) {
      vite.middlewares.use("/__pilot", async (_req, res) => {
        const html = await vite.transformIndexHtml("/__pilot", '<div id="fixture"></div><script type="module" src="/__pilot-fixture.js"></script>');
        res.setHeader("Content-Type","text/html"); res.end(html);
      });
    },
    resolveId(id) { if (id === "/__pilot-fixture.js") return resolve("apps/web/__pilot-fixture.js"); },
    load(id) { if (id.endsWith("/__pilot-fixture.js") || id.endsWith("\\__pilot-fixture.js")) return fixtureScript.replaceAll('"/@id/react"', '"react"').replaceAll('"/@id/react-dom/client"', '"react-dom/client"'); },
  }],
});
await server.listen();
const edge = process.env["ProgramFiles(x86)"] && resolve(process.env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe");
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(edge && existsSync(edge) ? { executablePath: edge } : {}) });
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  const app = new URL(server.resolvedUrls.local[0]).origin;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === app) return route.continue();
    if (url.origin !== "http://127.0.0.1:61916") return route.abort();
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (url.pathname.endsWith("/rpc/get_scale_ticket_pilot")) {
      const { p_branch_id } = route.request().postDataJSON();
      return route.fulfill({ json: snapshot[p_branch_id], headers });
    }
    return route.fulfill({ json: [], headers });
  });
  await page.goto(app + "/__pilot");
  await page.waitForFunction(() => document.querySelector("#status")?.textContent === "piloto");
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const waitCart = (expected) => page.waitForFunction((x) => document.querySelector("#carrito")?.textContent === x, JSON.stringify(expected));
  await click(KRETZ);
  await waitCart([["a", .107]]);
  await click(SYSTEL);
  await waitCart([["a", .107], ["b", 21.518]]);
  await click(BAR);
  await page.locator("#selector").waitFor();
  assert.equal(await page.locator("#selector button").count(), 3);
  await click("cancelar");
  await page.locator("#selector").waitFor({ state: "detached" });
  await waitCart([["a", .107], ["b", 21.518]]);
  await click(BAR);
  await click("Kretz Corta");
  await waitCart([["a", .107], ["b", 21.518], ["a", .215]]);
  await click(BAR);
  await page.locator("#selector").waitFor();
  await click("norte");
  await page.locator("#selector").waitFor({ state: "detached" });
  await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.includes(":norte:")));
  await click(BAR);
  await page.waitForFunction(() => document.querySelector("#resultado")?.textContent === "lector-anterior");
  await click("centro");
  await page.waitForFunction(() => document.querySelector("#status")?.textContent === "piloto");
  await page.context().setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await click(BAR);
  await page.locator("#selector").waitFor();
  await click("cancelar");
  await click("este");
  await click(BAR);
  await page.waitForFunction(() => document.querySelector("#mensaje")?.textContent.includes("no hay una copia"));
  console.log("Pasó: Aura + Systel, ambigüedad, cancelar, confirmar una vez, cambio de sucursal, caché offline y lector anterior.");
} finally {
  await browser?.close();
  await server.close();
}
