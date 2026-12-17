// Desde patagonia-os-v312. Todo local con Supabase simulado; no usa .env ni contacta ARCA.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";

const api = "http://127.0.0.1:61917";
const draft = { customerCondition: "consumidor_final", doc: "12345678", name: "Ana Offline" };
const fixture = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Invoicing } from "/src/features/invoicing/Invoicing.tsx";
import { toOfflineInvoiceDraft } from "/src/features/invoicing/invoicing-view.ts";
import { createPosSale } from "/src/features/sale/sale-service.ts";
import { addPendingSale, getPendingSales, confirmPendingSaleSynced } from "/src/features/sale/offline-queue.ts";
const input = {branchId:"centro",posShiftId:"turno",idempotencyKey:"venta-offline",items:[],payments:[{accountId:"cash",amount:200}],discountAmount:0,surchargeAmount:0};
window.fixture = {
  online: () => createPosSale({...input,idempotencyKey:"venta-online"}),
  save: (draft) => addPendingSale({...input,offlineInvoiceDraft:toOfflineInvoiceDraft({...draft,wanted:true})},{companyId:"empresa",total:200}),
  queue: getPendingSales,
  sync: async () => {
    const pending = (await getPendingSales())[0];
    const result = await createPosSale(pending.input);
    await confirmPendingSaleSynced(pending.localId,pending.input.idempotencyKey,result.saleId);
    return result.saleId;
  },
};
createRoot(document.getElementById("fixture")).render(createElement(Invoicing));
`;
const server = await createServer({
  configFile:false, envFile:false, root:resolve("apps/web"), esbuild:{jsx:"automatic"},
  optimizeDeps:{entries:[],include:["react","react/jsx-runtime","react-dom/client","@supabase/supabase-js"]},
  define:{"import.meta.env.VITE_SUPABASE_URL":JSON.stringify(api),"import.meta.env.VITE_SUPABASE_ANON_KEY":JSON.stringify("ficticia")},
  server:{host:"127.0.0.1",port:0,fs:{strict:false}},
  plugins:[{
    name:"offline-invoice-fixture", enforce:"pre",
    configureServer(vite) {
      vite.middlewares.use("/__manual_invoice", async (_req,res) => {
        const html = await vite.transformIndexHtml("/__manual_invoice",'<div id="fixture"></div><script type="module" src="/__manual_invoice_fixture.js"></script>');
        res.setHeader("Content-Type","text/html"); res.end(html);
      });
    },
    resolveId(id) {
      if (id === "/__manual_invoice_fixture.js") return resolve("apps/web/__manual_invoice_fixture.js");
      if (/\/auth\/AuthProvider(?:\.tsx)?$/.test(id)) return "\0fixture-auth";
      if (/\/branches\/BranchProvider(?:\.tsx)?$/.test(id)) return "\0fixture-branch";
    },
    load(id) {
      if (id.endsWith("__manual_invoice_fixture.js")) return fixture;
      if (id === "\0fixture-auth") return 'export const useAuth=()=>({profile:{id:"owner",role:"owner",plan:"full",company_id:"empresa",features:[]}});';
      if (id === "\0fixture-branch") return 'export const useActiveBranch=()=>({branchId:"centro",branches:[]});';
    },
  }],
});
await server.listen();
const edge = process.env["ProgramFiles(x86)"] && resolve(process.env["ProgramFiles(x86)"],"Microsoft/Edge/Application/msedge.exe");
let browser;
try {
  browser = await chromium.launch({headless:true,...(edge && existsSync(edge) ? {executablePath:edge} : {})});
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => console.error(error));
  const app = new URL(server.resolvedUrls.local[0]).origin;
  const events = [];
  let storedDraft = null;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === app) return route.continue();
    if (url.origin !== api) return route.abort();
    const headers = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*","Access-Control-Allow-Methods":"GET,POST,OPTIONS"};
    if (req.method() === "OPTIONS") return route.fulfill({status:204,headers});
    const send = (value) => route.fulfill({body:JSON.stringify(value),contentType:"application/json",headers});
    const path = url.pathname.split("/").at(-1);
    const data = req.postDataJSON();
    if (path === "company_fiscal_settings") return send([{cuit:"20329642330",business_name:"Demo",tax_condition:"monotributo",point_of_sale:1,default_vat_rate:0,enabled:true}]);
    if (path === "pos_sales") return send([{id:"venta1",total:200,created_at:new Date().toISOString()}]);
    if (path === "create_pos_sale") { events.push([path,data]); return send({sale_id:"online1",total:200}); }
    if (path === "create_pos_sale_with_offline_invoice_draft") { events.push([path,data]); storedDraft=data.p_invoice_draft; return send({sale_id:"venta1",total:200}); }
    if (path === "get_pos_offline_invoice_draft") return send(storedDraft);
    if (path === "request_invoice") { events.push([path,data]); return send({invoice_id:"factura1",letter:"C"}); }
    if (path === "arca-invoice") {
      if (data?.action !== "cert_status") events.push([data?.action,data]);
      return send(data?.action === "authorize" ? {results:[{id:"factura1",status:"autorizada",cae:"12345678901234"}]} : {hasCertificate:false});
    }
    return send([]);
  });
  await page.goto(app + "/__manual_invoice");
  await page.waitForFunction(() => Boolean(window.fixture));
  await page.evaluate(() => window.fixture.online());
  assert.deepEqual(events.map(([name]) => name), ["create_pos_sale"]);
  assert.ok(!("p_invoice_draft" in events[0][1]));
  await page.context().setOffline(true);
  await page.evaluate((value) => window.fixture.save(value), draft);
  await page.context().setOffline(false);
  await page.reload();
  await page.waitForFunction(() => Boolean(window.fixture));
  const queue = await page.evaluate(() => window.fixture.queue());
  assert.deepEqual(queue[0].input.offlineInvoiceDraft, draft);
  assert.equal(await page.evaluate(() => window.fixture.sync()), "venta1");
  assert.deepEqual(await page.evaluate(() => window.fixture.queue()), []);
  assert.deepEqual(events.map(([name]) => name), ["create_pos_sale","create_pos_sale_with_offline_invoice_draft"]);
  const facturar = page.getByRole("button",{name:"Facturar",exact:true});
  const doc = page.getByPlaceholder("CUIT o DNI (opcional)");
  const name = page.getByPlaceholder("Nombre o razón social (opcional)");
  const pedir = page.getByRole("button",{name:"Pedir factura",exact:true});
  await facturar.click();
  await doc.waitFor();
  assert.equal(await doc.inputValue(),"12345678");
  assert.equal(await name.inputValue(),"Ana Offline");
  await pedir.locator("..").getByRole("button",{name:"Cancelar",exact:true}).click();
  assert.equal(events.length,2);
  await facturar.click();
  await name.fill("Ana Corregida");
  await pedir.click();
  await page.getByText(/autorizada \(CAE 12345678901234/).waitFor();
  assert.deepEqual(events.map(([event]) => event), ["create_pos_sale","create_pos_sale_with_offline_invoice_draft","request_invoice","authorize"]);
  assert.equal(events[2][1].p_customer_name,"Ana Corregida");
  console.log("Pasó: venta online sin borrador, IndexedDB, sincronización sin emitir, precarga, cancelar y emisión manual.");
} finally {
  await browser?.close();
  await server.close();
}
