// Publica la página de venta (carpeta landing/ del repo) en SU sitio de Netlify, por API.
// La página de venta es un sitio aparte del sistema y no tiene el repo conectado: antes se subía a mano.
//
//   node scripts/deploy-landing.mjs sitios                 -> lista los sitios "patagonia" que ve el token (para saber el nombre)
//   node scripts/deploy-landing.mjs publicar <sitio>       -> sube landing/ y la deja publicada
//   node scripts/deploy-landing.mjs volver <sitio> [id]    -> vuelve a la versión anterior (o a la del id)
//
// <sitio> es el nombre del sitio en Netlify (ej. "mi-pagina"), su dominio o su id.
// Token en NETLIFY_AUTH_TOKEN (nunca en el chat ni en un archivo).
// Traba: nunca publica sobre el sitio del SISTEMA (por id, y además mirando si el sitio sirve /version.json).

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SISTEMA_SITE_ID = "2cbcab78-0bfb-42c5-bbcf-87791a7d2c89";
const TOKEN = process.env.NETLIFY_AUTH_TOKEN;
const DIR = process.env.LANDING_DIR ?? "../landing";
const API = process.env.NETLIFY_API ?? "https://api.netlify.com/api/v1";
// netlify.toml solo dice "publicar esta carpeta": la API no lo lee y no hace falta servirlo.
const NO_SUBIR = new Set(["/netlify.toml"]);

if (!TOKEN) throw new Error("Falta la variable NETLIFY_AUTH_TOKEN");

async function api(method, url, body, headers = {}) {
  const res = await fetch(API + url, { method, headers: { Authorization: `Bearer ${TOKEN}`, ...headers }, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push({ rel: "/" + path.relative(base, full).split(path.sep).join("/"), full });
  }
  return out;
}

const sha1 = (buf) => createHash("sha1").update(buf).digest("hex");
const dominios = (s) => [s.custom_domain, ...(s.domain_aliases ?? [])].filter(Boolean);
const limpio = (v) => String(v ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

async function todosLosSitios() {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const lote = await api("GET", `/sites?per_page=100&page=${page}`);
    out.push(...lote);
    if (lote.length < 100) break;
  }
  return out;
}

async function sitios() {
  const all = await todosLosSitios();
  const propios = all.filter((s) => /patagonia/i.test([s.name, ...dominios(s)].join(" ")));
  for (const s of propios) {
    const marca = s.id === SISTEMA_SITE_ID ? "  <- es el SISTEMA, no la página" : "";
    console.log(`- ${s.name}  (${dominios(s).join(", ") || "sin dominio propio"})${marca}`);
  }
  console.log(`Sitios que ve el token: ${all.length}. Con "patagonia" en el nombre o el dominio: ${propios.length}.`);
}

async function resolver(sitio) {
  const q = limpio(sitio);
  if (!q) throw new Error("Falta el sitio: nombre en Netlify, dominio o id.");
  const all = await todosLosSitios();
  const hits = all.filter((s) => s.id === q || limpio(s.name) === q || limpio(s.name) + ".netlify.app" === q || dominios(s).some((d) => limpio(d) === q));
  if (hits.length !== 1) throw new Error(`"${sitio}" coincide con ${hits.length} sitios de los ${all.length} que ve el token. Corré "sitios" para ver los nombres.`);
  const site = hits[0];
  if (site.id === SISTEMA_SITE_ID) throw new Error("Ese es el sitio del SISTEMA. La página de venta no se publica ahí.");
  // El sistema sirve /version.json (lo escribe vite.config.ts); la página de venta no.
  try {
    const r = await fetch(`${site.ssl_url ?? site.url}/version.json`, { redirect: "follow" });
    if (r.ok && /json/i.test(r.headers.get("content-type") ?? "")) {
      throw new Error(`El sitio "${site.name}" sirve /version.json: parece el sistema, no la página. No se publicó.`);
    }
  } catch (e) {
    if (/parece el sistema/.test(e.message)) throw e;
  }
  return site;
}

async function publicar(sitio) {
  const site = await resolver(sitio);
  const files = walk(DIR).filter((f) => !NO_SUBIR.has(f.rel)).map((f) => ({ ...f, data: fs.readFileSync(f.full) }));
  if (!files.some((f) => f.rel === "/index.html")) throw new Error(`No hay index.html en ${DIR}`);
  const digest = Object.fromEntries(files.map((f) => [f.rel, sha1(f.data)]));
  const anterior = site.published_deploy?.id ?? null;

  const deploy = await api("POST", `/sites/${site.id}/deploys`, JSON.stringify({ files: digest }), { "Content-Type": "application/json" });
  const required = new Set(deploy.required ?? []);
  let uploaded = 0;
  for (const f of files) {
    if (!required.has(digest[f.rel])) continue;
    await api("PUT", `/deploys/${deploy.id}/files${encodeURI(f.rel)}`, f.data, { "Content-Type": "application/octet-stream" });
    uploaded += 1;
  }
  for (let i = 0; i < 60; i++) {
    const d = await api("GET", `/deploys/${deploy.id}`);
    if (d.state === "ready") {
      console.log(JSON.stringify({ sitio: site.name, id: d.id, anterior, archivos: files.length, subidos: uploaded, url: site.ssl_url ?? site.url }));
      return;
    }
    if (d.state === "error") throw new Error("La publicación quedó en error: " + (d.error_message ?? ""));
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("La publicación no llegó a 'ready' a tiempo");
}

async function volver(sitio, id) {
  const site = await resolver(sitio);
  let target = id;
  if (!target) {
    const now = site.published_deploy?.id;
    const deploys = await api("GET", `/sites/${site.id}/deploys?per_page=50`);
    const previous = deploys
      .filter((d) => d.id !== now && d.state === "ready" && d.published_at)
      .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0];
    if (!previous) throw new Error("No encontré una versión anterior publicada");
    target = previous.id;
  }
  const d = await api("POST", `/sites/${site.id}/deploys/${target}/restore`, "{}", { "Content-Type": "application/json" });
  console.log(JSON.stringify({ sitio: site.name, id: d.id, state: d.state, url: site.ssl_url ?? site.url }));
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "sitios") await sitios();
else if (cmd === "publicar") await publicar(a);
else if (cmd === "volver") await volver(a, b);
else console.log("Uso: node scripts/deploy-landing.mjs sitios | publicar <sitio> | volver <sitio> [deployId]");
