import { useEffect, useState } from "react";
import { lazyPage, PageFrame, prefetchPages } from "./components/LazyPage";
import { Layout, type Page } from "./components/Layout";
import { Dashboard } from "./features/dashboard/Dashboard";
import { RepartoHome } from "./features/route/RepartoHome";
import { Sale } from "./features/sale/Sale";
import { PosSessionProvider } from "./features/sale/PosSessionProvider";
import { RouteSale } from "./features/route/RouteSale";
import { Login } from "./features/auth/Login";
import { ResetPassword } from "./features/auth/ResetPassword";
import { useAuth } from "./features/auth/AuthProvider";
import { canAccessPage, firstAccessiblePage, isReparto } from "./features/auth/permissions";
import { BranchProvider } from "./features/branches/BranchProvider";
import { isSupabaseConfigured } from "./lib/supabase";
import { setSerialTabPage } from "./features/inventory/kretz/serial-tabs";
import { trackPageVisit } from "./lib/page-usage";
import { NAVIGATE_EVENT } from "./lib/navigate";
import { isUpdatePending, reloadIntoPage, takePageAfterUpdate, useUpdateCheck } from "./lib/app-update";

// Mostrador e Inicio van en el paquete principal; el resto se baja al abrirlo (ver LazyPage.tsx).
const Inventory = lazyPage(() => import("./features/inventory/Inventory"), "Inventory");
const ProductsLookup = lazyPage(() => import("./features/products/ProductsLookup"), "ProductsLookup");
const Purchases = lazyPage(() => import("./features/purchases/Purchases"), "Purchases");
const Shifts = lazyPage(() => import("./features/shifts/Shifts"), "Shifts");
const Treasury = lazyPage(() => import("./features/shifts/Treasury"), "Treasury");
const HowAmIDoing = lazyPage<"HowAmIDoing", { onNavigate?: (page: Page) => void }>(() => import("./features/overview/HowAmIDoing"), "HowAmIDoing");
const ReportsHome = lazyPage(() => import("./features/overview/ReportsHome"), "ReportsHome");
const AccountsReport = lazyPage(() => import("./features/accounts/AccountsReport"), "AccountsReport");
const Expenses = lazyPage(() => import("./features/accounts/Expenses"), "Expenses");
const SalesReport = lazyPage(() => import("./features/accounts/SalesReport"), "SalesReport");
const Employees = lazyPage(() => import("./features/employees/Employees"), "Employees");
const ProfitHome = lazyPage(() => import("./features/overview/ProfitHome"), "ProfitHome");
const Carcass = lazyPage(() => import("./features/carcass/Carcass"), "Carcass");
const Branches = lazyPage(() => import("./features/branches/Branches"), "Branches");
const Recipes = lazyPage(() => import("./features/recipes/Recipes"), "Recipes");
const Frigorifico = lazyPage(() => import("./features/frigorifico/Frigorifico"), "Frigorifico");
const Orders = lazyPage(() => import("./features/orders/Orders"), "Orders");
const TransfersPage = lazyPage(() => import("./features/transfers/TransfersPage"), "TransfersPage");
const Planta = lazyPage(() => import("./features/planta/Planta"), "Planta");
const Freezer = lazyPage(() => import("./features/freezer/Freezer"), "Freezer");
const FiambrePieces = lazyPage(() => import("./features/products/FiambrePieces"), "FiambrePieces");
const ProductBarcodes = lazyPage(() => import("./features/products/ProductBarcodes"), "ProductBarcodes");
const Promotions = lazyPage(() => import("./features/pricing/Promotions"), "Promotions");
const Coupons = lazyPage(() => import("./features/pricing/Coupons"), "Coupons");
const OnlineStoreSettings = lazyPage(() => import("./features/storefront/OnlineStoreSettings"), "OnlineStoreSettings");
const PurchaseOrders = lazyPage(() => import("./features/purchases/PurchaseOrders"), "PurchaseOrders");
const StockTake = lazyPage(() => import("./features/inventory/StockTake"), "StockTake");
const Expiries = lazyPage(() => import("./features/inventory/Expiries"), "Expiries");
const IibbPadrones = lazyPage(() => import("./features/invoicing/IibbPadrones"), "IibbPadrones");
const ChainReport = lazyPage(() => import("./features/reports/ChainReport"), "ChainReport");
const RemitosX = lazyPage(() => import("./features/sale/RemitosX"), "RemitosX");
const LoyaltyProgram = lazyPage(() => import("./features/loyalty/LoyaltyProgram"), "LoyaltyProgram");
const WhatsApp = lazyPage(() => import("./features/whatsapp/WhatsApp"), "WhatsApp");
const Scales = lazyPage(() => import("./features/scales/Scales"), "Scales");
const Reconciliation = lazyPage(() => import("./features/reconciliation/Reconciliation"), "Reconciliation");
const Cheques = lazyPage(() => import("./features/cheques/Cheques"), "Cheques");
const Invoicing = lazyPage(() => import("./features/invoicing/Invoicing"), "Invoicing");
const Accounting = lazyPage(() => import("./features/accounting/Accounting"), "Accounting");
const Creditors = lazyPage(() => import("./features/creditors/Creditors"), "Creditors");
const Customers = lazyPage(() => import("./features/customers/Customers"), "Customers");
const Export = lazyPage(() => import("./features/export/Export"), "Export");
const ImportData = lazyPage(() => import("./features/import/ImportData"), "ImportData");
const Users = lazyPage(() => import("./features/users/Users"), "Users");
const AuditLog = lazyPage(() => import("./features/audit/AuditLog"), "AuditLog");
// Venta en ruta va en el paquete principal (como Mostrador): el vendedor la abre sin señal.
const RouteTrucks = lazyPage(() => import("./features/route/RouteTrucks"), "RouteTrucks");
const DeliveryRoutes = lazyPage(() => import("./features/route/DeliveryRoutes"), "DeliveryRoutes");
const AdminCreateClient = lazyPage(() => import("./features/admin/AdminCreateClient"), "AdminCreateClient");
const ScaleQuotesApp = lazyPage(() => import("./features/scale-quotes/ScaleQuotesApp"), "ScaleQuotesApp");

export default function App() {
  // Si la web se recargó sola por una versión nueva (lib/app-update.ts), abre la pantalla que se había elegido.
  const [page, setPage] = useState<Page>(() => (takePageAfterUpdate() as Page | null) ?? "dashboard");
  const { loading, session, profile, passwordRecovery, isPlatformAdmin, isScaleSeller } = useAuth();
  useUpdateCheck();

  // Cambiar de pantalla desde el menú es el momento seguro para pasar a la versión nueva (nada a medio cargar).
  const goToPage = (target: Page) => {
    if (target !== page && isUpdatePending()) {
      reloadIntoPage(target);
      return;
    }
    setPage(target);
  };

  useEffect(() => {
    setSerialTabPage(page);
  }, [page]);

  useEffect(() => {
    prefetchPages();
  }, []);

  // Una pantalla puede pedir ir a otra (lib/navigate.ts); si el usuario no la puede ver, el guard de abajo lo devuelve.
  useEffect(() => {
    const onNavigate = (e: Event) => {
      const target = (e as CustomEvent<Page>).detail;
      if (target) setPage(target);
    };
    window.addEventListener(NAVIGATE_EVENT, onNavigate);
    return () => window.removeEventListener(NAVIGATE_EVENT, onNavigate);
  }, []);

  // Qué pantallas usa cada empresa (pestaña Resumen del panel de plataforma).
  useEffect(() => {
    if (profile && canAccessPage(profile, page)) trackPageVisit(page);
  }, [profile, page]);

  useEffect(() => {
    if (profile && !canAccessPage(profile, page)) {
      setPage(firstAccessiblePage(profile));
    }
  }, [profile, page]);

  if (loading) return <main className="loading-page">Cargando Patagonia OS…</main>;

  if (isSupabaseConfigured && passwordRecovery) {
    return <ResetPassword />;
  }

  if (isSupabaseConfigured && session && isPlatformAdmin && !profile) {
    return <PageFrame><AdminCreateClient /></PageFrame>;
  }

  // Quien vende balanzas (296): no tiene empresa; solo ve los presupuestos de balanzas.
  if (isSupabaseConfigured && session && isScaleSeller && !profile) {
    return <PageFrame><ScaleQuotesApp /></PageFrame>;
  }

  if (isSupabaseConfigured && (!session || !profile)) {
    return <Login />;
  }

  const allowed = canAccessPage(profile, page);

  return (
    <BranchProvider>
      <PosSessionProvider key={`${profile?.id}:${profile?.company_id}`}>
      <Layout page={page} onPageChange={goToPage}>
        {!allowed && (
          <div className="message warning">No tenés permiso para ver esta sección. Consultá con el dueño o administrador.</div>
        )}
        <PageFrame key={page}>
        {allowed && page === "dashboard" && (isReparto(profile) ? <RepartoHome onNavigate={goToPage} /> : <Dashboard onNavigate={goToPage} />)}
        {allowed && page === "sale" && <Sale />}
        {allowed && page === "route" && <RouteSale />}
        {allowed && page === "route_trucks" && <RouteTrucks />}
        {allowed && page === "delivery_routes" && <DeliveryRoutes />}
        {allowed && page === "products" && <ProductsLookup />}
        {allowed && page === "inventory" && <Inventory />}
        {allowed && page === "purchases" && <Purchases />}
        {allowed && page === "shifts" && <Shifts />}
        {allowed && page === "treasury" && <Treasury />}
        {allowed && page === "employees" && <Employees />}
        {allowed && page === "profitability" && <ProfitHome />}
        {allowed && page === "carcass" && <Carcass />}
        {allowed && page === "branches" && <Branches />}
        {allowed && page === "recipes" && <Recipes />}
        {allowed && page === "frigorifico" && <Frigorifico />}
        {allowed && page === "orders" && <Orders />}
        {allowed && page === "transfers" && <TransfersPage />}
        {allowed && page === "planta" && <Planta />}
        {allowed && page === "freezer" && <Freezer />}
        {allowed && page === "pieces" && <FiambrePieces />}
        {allowed && page === "barcodes" && <ProductBarcodes />}
        {allowed && page === "promotions" && <Promotions />}
        {allowed && page === "coupons" && <Coupons />}
        {allowed && page === "online_store" && <OnlineStoreSettings />}
        {allowed && page === "purchase_orders" && <PurchaseOrders />}
        {allowed && page === "stock_take" && <StockTake />}
        {allowed && page === "expiries" && <Expiries />}
        {allowed && page === "iibb" && <IibbPadrones />}
        {allowed && page === "chain_report" && <ChainReport />}
        {allowed && page === "loyalty" && <LoyaltyProgram />}
        {allowed && page === "remitos" && <RemitosX />}
        {allowed && page === "whatsapp" && <WhatsApp />}
        {allowed && page === "scales" && <Scales />}
        {allowed && page === "reconciliation" && <Reconciliation />}
        {allowed && page === "cheques" && <Cheques />}
        {allowed && page === "invoicing" && <Invoicing />}
        {allowed && page === "accounting" && <Accounting />}
        {allowed && page === "creditors" && <Creditors />}
        {allowed && page === "customers" && <Customers />}
        {allowed && page === "overview" && <HowAmIDoing onNavigate={setPage} />}
        {allowed && page === "reports" && <ReportsHome />}
        {allowed && page === "accounts" && <AccountsReport />}
        {allowed && page === "sales_report" && <SalesReport />}
        {allowed && page === "expenses" && <Expenses />}
        {allowed && page === "export" && <Export />}
        {allowed && page === "import" && <ImportData />}
        {allowed && page === "users" && <Users />}
        {allowed && page === "audit" && <AuditLog />}
        </PageFrame>
      </Layout>
      </PosSessionProvider>
    </BranchProvider>
  );
}
