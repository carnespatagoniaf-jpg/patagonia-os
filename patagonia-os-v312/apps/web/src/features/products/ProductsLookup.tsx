import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { formatMoney } from "../shifts/format";
import { ScaleSyncPanel } from "../inventory/ScaleSyncPanel";
import { MyScale } from "../scales/MyScale";
import { ScaleSupportTools } from "../scales/ScaleSupportTools";
import { ScaleButton } from "../scales/ScaleButton";
import { useActiveBranch } from "../branches/BranchProvider";
import { useAuth } from "../auth/AuthProvider";
import { useBranchZone } from "../pricing/useBranchZone";
import { can, isFiambreria, isSupermercado, planAllows } from "../auth/permissions";
import { argentinaToday, promoForProduct, promoShortLabel, type Promotion } from "../pricing/promo-engine";
import { listPromotions, productCategoryMap } from "../pricing/promotions-service";
import { LABELS_PER_PAGE, buildShelfLabelsHtml } from "./shelf-labels";
import { pricePer100g } from "./fiambreria";
import { compareByCode, getCompanyName, listCategoriesForLookup, listProductPrices, type ProductPriceRow } from "./products-service";
import { buildWallListHtml, groupByCategory } from "./wall-list";
import { buildPosterHtml, defaultDetail } from "./price-poster";

const UNIT_LABELS: Record<ProductPriceRow["unit"], string> = { kg: "kg", unit: "unidad", box: "caja" };

type LabelSize = "chica" | "mediana" | "grande" | "cartel";

const LABEL_SIZE_OPTIONS: { value: LabelSize; label: string; hint: string }[] = [
  { value: "chica", label: "Chica", hint: "para frascos y paquetes chicos (ej. mayonesa)" },
  { value: "mediana", label: "Mediana", hint: "tamaño normal" },
  { value: "grande", label: "Grande", hint: "para cortes o carteles bien visibles" },
  { value: "cartel", label: "Cartel A4", hint: "cartel de oferta para el mostrador, media hoja A4" }
];

const LABEL_SIZE_STYLES: Record<Exclude<LabelSize, "cartel">, { box: string; name: number; price: number; padding: string }> = {
  chica: { box: "260px", name: 16, price: 26, padding: "14px 10px" },
  mediana: { box: "380px", name: 24, price: 40, padding: "30px 16px" },
  grande: { box: "520px", name: 32, price: 56, padding: "50px 24px" }
};

// Hoja A4 real (96 dpi) achicada para la vista previa del cartel.
const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;
const POSTER_PREVIEW_SCALE = 0.45;

// El cartel A4 se imprime desde un iframe propio (su HTML trae @page A4 sin
// márgenes), así no depende del CSS de impresión general de la app.
function printPosterHtml(html: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    win.focus();
    win.print();
    setTimeout(() => frame.remove(), 1000);
  }, 250);
}

const DEMO_ROWS: ProductPriceRow[] = demoProducts
  .filter((p) => p.active ?? true)
  .map((p) => ({ id: p.id, code: p.code, name: p.name, unit: p.unit, priceRetail: p.priceRetail, categoryId: p.code.startsWith("POL") ? "demo-pollo" : "demo-vacuno" }))
  .sort((a, b) => compareByCode(a.code, b.code));
const DEMO_CATEGORIES = [
  { id: "demo-vacuno", name: "Vacuno" },
  { id: "demo-pollo", name: "Pollo" }
];

export function ProductsLookup() {
  const [rawProducts, setProducts] = useState<ProductPriceRow[]>(isSupabaseConfigured ? [] : DEMO_ROWS);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [search, setSearch] = useState("");
  const [labelProduct, setLabelProduct] = useState<ProductPriceRow | null>(null);
  const [labelSize, setLabelSize] = useState<LabelSize>("mediana");
  const labelRef = useRef<HTMLElement>(null);
  const [companyName, setCompanyName] = useState(isSupabaseConfigured ? "" : "Carnes Patagonia");
  const { profile } = useAuth();
  // Sistema Fiambrería (250): el precio por kilo también por 100 g ("200 de jamón").
  const per100 = isFiambreria(profile);
  // Supermercado (etapa 3): carteles de góndola de toda la lista, con la promoción de cada producto.
  const supermercado = isSupermercado(profile);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [categoryOf, setCategoryOf] = useState<Map<string, string | null>>(new Map());
  useEffect(() => {
    if (!supermercado) return;
    void listPromotions().then(setPromotions).catch(() => undefined);
    void productCategoryMap().then(setCategoryOf).catch(() => undefined);
  }, [supermercado]);
  // Dividido por categoría como Stock, y la hoja de códigos para la pared (dueño 06/12).
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>(isSupabaseConfigured ? [] : DEMO_CATEGORIES);
  const [categoryFilter, setCategoryFilter] = useState("");
  const [wallWithPrices, setWallWithPrices] = useState(false);
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    void listCategoriesForLookup().then(setCategories);
  }, []);
  const { branchId } = useActiveBranch();
  // Plan Empresa (migración 192): el precio de la zona de este local (consulta, cartel y balanza).
  const zone = useBranchZone(branchId);
  const products = zone.withZonePrices(rawProducts);

  // Productos propios de cada local (migración 244): se filtra por local SOLO con esa pantalla prendida. Sin ella
  // todos son de todos los locales, y una base sin la 244 no tiene products_price_list.branch_id: el filtro
  // hacía fallar la consulta y Productos quedaba vacío en todas las empresas (real, 30/11).
  const perBranchProducts = Boolean(profile?.features?.includes("productos_por_local"));
  const filterBranch = perBranchProducts ? branchId : null;
  const [loadError, setLoadError] = useState<string | null>(null);

  // Si la carga falla (internet que se corta, sesión vencida) se prueba una vez más y después se avisa con
  // "Reintentar": antes quedaba la lista vacía con "0 productos", como si el local no tuviera ninguno.
  const loadProducts = useCallback(async (autoRetry: boolean) => {
    if (!isSupabaseConfigured) return;
    setLoading(true);
    setLoadError(null);
    for (let attempt = 0; ; attempt++) {
      try {
        setProducts(await listProductPrices(filterBranch));
        break;
      } catch (err) {
        if (autoRetry && attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          continue;
        }
        setLoadError(err instanceof Error ? err.message : String(err));
        break;
      }
    }
    setLoading(false);
  }, [filterBranch]);

  useEffect(() => {
    void loadProducts(true);
  }, [loadProducts]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    getCompanyName(profile?.company_id).then(setCompanyName);
  }, [profile?.company_id]);

  useEffect(() => {
    if (labelProduct) labelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [labelProduct]);

  // Sin importar acentos ni mayúsculas ("cajon" encuentra "Cajón").
  const plain = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const searchText = plain(search);
  const filtered = products.filter(
    (p) =>
      (!categoryFilter || (categoryFilter === "sin-categoria" ? !categories.some((c) => c.id === p.categoryId) : p.categoryId === categoryFilter)) &&
      (plain(p.name).includes(searchText) || plain(p.code).includes(searchText))
  );
  const groups = groupByCategory(filtered, categories);
  const hasUncategorized = categories.length > 0 && products.some((p) => !categories.some((c) => c.id === p.categoryId));
  const sizeStyle = labelSize === "cartel" ? null : LABEL_SIZE_STYLES[labelSize];
  const posterHtml =
    labelProduct && labelSize === "cartel"
      ? buildPosterHtml({
          business: companyName,
          name: labelProduct.name,
          price: labelProduct.priceRetail,
          // Fiambrería (250): el cartel dice también cuánto son 100 g.
          detail: per100 && labelProduct.unit === "kg" ? `el kilo · ${formatMoney(pricePer100g(labelProduct.priceRetail))} los 100 g` : defaultDetail(labelProduct.unit)
        })
      : "";

  function printShelfLabels() {
    const today = argentinaToday();
    const labels = filtered.map((p) => {
      const promo = promoForProduct(p.id, categoryOf.get(p.id) ?? null, promotions, { date: today.date, isoDay: today.isoDay, branchId: branchId ?? null });
      return { name: p.name, code: p.code, price: p.priceRetail, detail: defaultDetail(p.unit), promo: promo ? promoShortLabel(promo, formatMoney) : null };
    });
    printPosterHtml(buildShelfLabelsHtml(labels, companyName || "Patagonia OS"));
  }

  // La hoja para la pared sale de lo que se ve abajo (categoría elegida y búsqueda).
  function printWallList() {
    const date = new Date().toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", year: "numeric" });
    printPosterHtml(buildWallListHtml(groups, { business: companyName, date, withPrices: wallWithPrices }));
  }

  function handlePrint() {
    if (posterHtml) printPosterHtml(posterHtml);
    else window.print();
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">PRODUCTOS</p>
          <h1>Productos y precios</h1>
          <p className="muted">Consultá el precio de venta de cualquier producto, o imprimí una etiqueta para la góndola.</p>
        </div>
        {planAllows(profile, "estandar") && (
          <ScaleButton>
            <MyScale products={products} branchId={branchId} />
            {can(profile, "scales.send") && (
              <ScaleSupportTools>
                <ScaleSyncPanel products={products} />
              </ScaleSupportTools>
            )}
          </ScaleButton>
        )}
      </header>

      <section className="panel">
        <div className="panel-title">
          <h2>Buscar producto</h2>
          <span>{loading ? "Cargando…" : loadError ? "" : `${filtered.length} productos`}</span>
        </div>
        {supermercado && filtered.length > 0 && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
            <button type="button" className="secondary" onClick={printShelfLabels}>
              Imprimir carteles de góndola ({filtered.length}{filtered.length > LABELS_PER_PAGE ? `, ${Math.ceil(filtered.length / LABELS_PER_PAGE)} hojas` : ""})
            </button>
            <span className="muted" style={{ fontSize: 13 }}>De la lista de abajo (buscá para elegir un rubro o una marca). Con la promoción de hoy si tiene.</span>
          </div>
        )}
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
          <input
            type="text"
            placeholder="Buscar por nombre o código…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ flex: "1 1 240px", maxWidth: 320 }}
          />
          {filtered.length > 0 && (
            <>
              <button type="button" className="secondary" onClick={printWallList} title="Hoja A4 con los códigos por categoría, para pegar en la pared">
                🖨️ Imprimir lista de códigos
              </button>
              <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                <input type="checkbox" checked={wallWithPrices} onChange={(e) => setWallWithPrices(e.target.checked)} />
                con precios
              </label>
            </>
          )}
        </div>
        {categories.length > 0 && (
          <div className="ws-chips" style={{ marginBottom: 12 }}>
            <button className={categoryFilter === "" ? "ws-chip active" : "ws-chip"} onClick={() => setCategoryFilter("")}>Todas</button>
            {categories.map((c) => (
              <button key={c.id} className={categoryFilter === c.id ? "ws-chip active" : "ws-chip"} onClick={() => setCategoryFilter(categoryFilter === c.id ? "" : c.id)}>{c.name}</button>
            ))}
            {hasUncategorized && (
              <button className={categoryFilter === "sin-categoria" ? "ws-chip active" : "ws-chip"} onClick={() => setCategoryFilter(categoryFilter === "sin-categoria" ? "" : "sin-categoria")}>Sin categoría</button>
            )}
          </div>
        )}
        <table className="data-table">
          <thead>
            <tr>
              <th>Código</th>
              <th>Producto</th>
              <th className="num">Precio</th>
              {per100 && <th className="num">100 g</th>}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group.key}>
                {categories.length > 0 && (
                  <tr className="group-row">
                    <td colSpan={per100 ? 5 : 4}>
                      {group.label} <span className="muted" style={{ fontWeight: 400 }}>({group.products.length})</span>
                    </td>
                  </tr>
                )}
                {group.products.map((product) => (
              <tr key={product.id}>
                <td>{product.code}</td>
                <td>{product.name} <span className="muted">({UNIT_LABELS[product.unit]})</span></td>
                <td className="num">{formatMoney(product.priceRetail)}</td>
                {per100 && <td className="num">{product.unit === "kg" ? formatMoney(pricePer100g(product.priceRetail)) : ""}</td>}
                <td>
                  <button className="secondary" onClick={() => setLabelProduct(product)}>Preparar etiqueta</button>
                </td>
              </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        {loadError && !loading && (
          <div className="form-box" role="alert" style={{ marginTop: 12 }}>
            <p><strong>No se pudieron cargar los productos.</strong> Revisá que haya internet y tocá Reintentar.</p>
            <p className="muted">Detalle: {loadError}</p>
            <button onClick={() => void loadProducts(false)}>Reintentar</button>
          </div>
        )}
        {filtered.length === 0 && !loading && !loadError && <p className="muted">No se encontraron productos.</p>}
      </section>

      {labelProduct && (
        <section className="panel print-area" style={{ marginTop: 18, textAlign: "center" }} ref={labelRef}>
          <div className="panel-title no-print">
            <h2>Etiqueta: {labelProduct.name}</h2>
            <div>
              <button className="secondary" onClick={() => setLabelProduct(null)}>Cerrar</button>
            </div>
          </div>
          <div className="cash-banner-form no-print" style={{ justifyContent: "center", marginBottom: 10 }}>
            {LABEL_SIZE_OPTIONS.map((option) => (
              <button
                key={option.value}
                className={labelSize === option.value ? "" : "secondary"}
                onClick={() => setLabelSize(option.value)}
                title={option.hint}
              >
                {option.label}
              </button>
            ))}
            <button onClick={handlePrint}>Imprimir</button>
          </div>
          <p className="muted no-print" style={{ marginBottom: 14 }}>
            {LABEL_SIZE_OPTIONS.find((o) => o.value === labelSize)?.hint} — se imprime en hoja A4, después se recorta.
          </p>
          {posterHtml && (
            <div
              className="no-print"
              style={{
                width: A4_WIDTH_PX * POSTER_PREVIEW_SCALE,
                height: (A4_HEIGHT_PX / 2) * POSTER_PREVIEW_SCALE,
                margin: "0 auto",
                overflow: "hidden",
                boxShadow: "0 1px 6px rgba(0,0,0,.18)",
                background: "#fff"
              }}
            >
              <iframe
                title="Vista previa del cartel"
                srcDoc={posterHtml}
                style={{
                  width: A4_WIDTH_PX,
                  height: A4_HEIGHT_PX,
                  border: 0,
                  transform: `scale(${POSTER_PREVIEW_SCALE})`,
                  transformOrigin: "0 0",
                  pointerEvents: "none"
                }}
              />
            </div>
          )}
          {sizeStyle && (
          <div
            style={{
              maxWidth: sizeStyle.box,
              margin: "0 auto",
              padding: sizeStyle.padding,
              border: "1px dashed #999"
            }}
          >
            <p style={{ fontSize: sizeStyle.name, fontWeight: 700, margin: 0 }}>{labelProduct.name}</p>
            <p style={{ fontSize: sizeStyle.price, fontWeight: 800, margin: "10px 0 0" }}>{formatMoney(labelProduct.priceRetail)}</p>
            <p className="muted" style={{ marginTop: 4 }}>por {UNIT_LABELS[labelProduct.unit]}</p>
            {per100 && labelProduct.unit === "kg" && <p style={{ margin: "4px 0 0", fontWeight: 700 }}>{formatMoney(pricePer100g(labelProduct.priceRetail))} los 100 g</p>}
          </div>
          )}
        </section>
      )}
    </>
  );
}
