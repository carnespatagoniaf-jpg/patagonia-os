
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Lock, LogOut, MapPin, Menu, Mountain, Pencil, PlayCircle, Plus, X } from "lucide-react";
import { envasadoNavGroups, fiambreriaNavGroups, frigoNavGroups, navGroups, repartoNavGroups, supermercadoNavGroups, visibleItem, type VisibleItem } from "./nav";
import { TUTORIALS_PLAYLIST, tutorialsFor, youtubeUrl } from "./tutorials";
import { useAuth } from "../features/auth/AuthProvider";
import { PLAN_LABELS, canAccessPage, companySystem, hiddenInBranch, isReparto, planAllows, profilePlan, type Page } from "../features/auth/permissions";

/**
 * Facturas (ARCA) visible para todos (decisión del dueño, 14/10): se cargan los datos fiscales y se ven los pasos de
 * ARCA; "Probar conexión con ARCA" y la factura en Mostrador se activan cuando esté la parte 2 (Edge Function).
 */
const SHOW_INVOICING = true;
import { useActiveBranch } from "../features/branches/BranchProvider";
import { TrialBanner } from "./TrialBanner";
import { NewsBanner } from "./NewsBanner";
import { authErrorText } from "../lib/auth-errors";
import { useInvoiceRetry } from "../features/invoicing/useInvoiceRetry";
import { HelpChat } from "../features/help/HelpChat";
import { OrdersAlert } from "../features/orders/OrdersAlert";
import { daySummary } from "../features/orders/orders-logic";
import { useOrdersToday } from "../features/orders/useOrdersToday";
import { useWhatsAppUnread } from "../features/whatsapp/useWhatsAppUnread";
import { localDateIso } from "../features/shifts/format";

export type { Page };

interface Props {
  page: Page;
  onPageChange: (page: Page) => void;
  children: ReactNode;
}

function BranchSwitcher({ actions = false }: { actions?: boolean }) {
  const { branchId, branches, canSwitch, canManage: canManageBranches, setBranchId, addBranch, renameBranch } = useActiveBranch();
  // Sistema de Reparto (246): sin sucursales. Se puede mirar el depósito o un camión, pero no crear ni renombrar acá.
  const { profile } = useAuth();
  const canManage = canManageBranches && !isReparto(profile);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [showRename, setShowRename] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [error, setError] = useState("");

  const currentName = branches.find((b) => b.id === branchId)?.name;

  // El selector queda arriba; las acciones de administración van al pie del menú.
  if (!actions) {
    const pin = <span className="workspace-location-icon"><MapPin size={17} aria-hidden="true" /></span>;
    if (!canSwitch) {
      return currentName ? (
        <div className="workspace-location">
          {pin}
          <div className="workspace-location-text">
            <span className="workspace-location-label">Sucursal activa</span>
            <strong className="workspace-location-name">{currentName}</strong>
          </div>
        </div>
      ) : null;
    }
    if (!branches.length) return null;
    return (
      <label className="workspace-location workspace-location--interactive">
        {pin}
        <span className="workspace-location-label">Sucursal activa</span>
        <select className="workspace-location-select" value={branchId ?? ""} onChange={(e) => setBranchId(e.target.value)}>
          {branchId === null && <option value="" disabled>Elegí una sucursal</option>}
          {branches.map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </select>
        <ChevronDown className="workspace-location-chevron" size={15} aria-hidden="true" />
      </label>
    );
  }

  if (!canManage || !canSwitch) return null;

  async function handleAdd() {
    try {
      if (!newName.trim()) throw new Error("Ingresá un nombre.");
      await addBranch(newName.trim());
      setNewName("");
      setShowNewForm(false);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo crear la sucursal.");
    }
  }

  async function handleRename() {
    if (!branchId) return;
    const name = renameValue.trim();
    if (!name) { setError("Ingresá un nombre."); return; }
    setRenameBusy(true);
    try {
      await renameBranch(branchId, name);
      setShowRename(false);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cambiar el nombre.");
    } finally {
      setRenameBusy(false);
    }
  }

  return (
    <div className="sidebar-branch-actions">
      <button type="button" className={showRename ? "nav-item active" : "nav-item"} aria-expanded={showRename}
        onClick={() => { setRenameValue(currentName ?? ""); setShowRename(!showRename); setShowNewForm(false); setError(""); }}>
        <Pencil size={19} aria-hidden="true" />
        Cambiar nombre
      </button>
      {showRename && (
        <div className="branch-switcher-new">
          <input placeholder="Nuevo nombre" value={renameValue} maxLength={60} onChange={(e) => setRenameValue(e.target.value)} />
          <button className="secondary" disabled={renameBusy} onClick={handleRename}>Guardar</button>
          <button className="secondary" onClick={() => { setShowRename(false); setError(""); }}>Cancelar</button>
        </div>
      )}

      <button type="button" className={showNewForm ? "nav-item active" : "nav-item"} aria-expanded={showNewForm}
        onClick={() => { setShowNewForm(!showNewForm); setShowRename(false); setError(""); }}>
        <Plus size={19} aria-hidden="true" />
        Nueva sucursal
      </button>
      {showNewForm && (
        <div className="branch-switcher-new">
          <input placeholder="Nombre de la sucursal" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button className="secondary" onClick={handleAdd}>Guardar</button>
          <button className="secondary" onClick={() => { setShowNewForm(false); setError(""); }}>Cancelar</button>
        </div>
      )}
      {error && <p className="branch-switcher-error">{error}</p>}
    </div>
  );
}

function ChangePasswordForm() {
  const { updatePassword } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSave() {
    setMessage("");
    if (password.length < 6) { setMessage("Mínimo 6 caracteres."); return; }
    if (password !== confirm) { setMessage("No coinciden."); return; }
    setBusy(true);
    try {
      await updatePassword(password);
      setOpen(false);
      setPassword("");
      setConfirm("");
    } catch (err) {
      setMessage(authErrorText(err, "No se pudo cambiar."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" className={open ? "nav-item active" : "nav-item"} aria-expanded={open} onClick={() => { setOpen(!open); setMessage(""); }}>
        <Lock size={19} aria-hidden="true" />
        Cambiar contraseña
      </button>
      {open && (
        <div className="branch-switcher-new">
          <input type="password" placeholder="Contraseña nueva" value={password} onChange={(e) => setPassword(e.target.value)} />
          <input type="password" placeholder="Confirmar" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <button className="secondary" disabled={busy} onClick={handleSave}>{busy ? "Guardando…" : "Guardar"}</button>
          <button className="secondary" onClick={() => { setOpen(false); setMessage(""); }}>Cancelar</button>
          {message && <p className="branch-switcher-error">{message}</p>}
        </div>
      )}
    </div>
  );
}

/** "Ver video" arriba de cada pantalla: abre en YouTube el tutorial de esa pantalla (y los otros, si hay más de uno). */
function TutorialLinks({ page }: { page: Page }) {
  const videos = tutorialsFor(page);
  if (videos.length === 0) return null;
  const [main, ...others] = videos;
  return (
    <div className="tutorial-links no-print">
      <a className="tutorial-link" href={youtubeUrl(main)} target="_blank" rel="noopener noreferrer">
        <PlayCircle size={16} /> Ver video: {main.title}
      </a>
      {others.length > 0 && (
        <details className="tutorial-more">
          <summary>Más videos</summary>
          <div className="tutorial-more-list">
            {others.map((v) => (
              <a key={v.youtubeId} href={youtubeUrl(v)} target="_blank" rel="noopener noreferrer"><PlayCircle size={14} /> {v.title}</a>
            ))}
            <a href={TUTORIALS_PLAYLIST} target="_blank" rel="noopener noreferrer">Todos los videos</a>
          </div>
        </details>
      )}
    </div>
  );
}

/** El rol en castellano (antes se veía "owner" o "cashier"). */
const ROLE_LABELS: Record<string, string> = { owner: "Dueño", admin: "Administrador", manager: "Encargado", cashier: "Cajero/a", production: "Producción", readonly: "Solo lectura", accountant: "Contador" };
function roleLabel(role: string | null | undefined): string {
  return role ? ROLE_LABELS[role] ?? role : "sin rol";
}

export function Layout({ page, onPageChange, children }: Props) {
  const { profile, signOut } = useAuth();
  const { branchId } = useActiveBranch();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapseDesktopNav, setCollapseDesktopNav] = useState(false);
  const desktopMenuLabel = collapseDesktopNav ? "Mostrar menú" : "Plegar menú";
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLElement>(null);

  useEffect(() => {
    if (menuOpen) closeButton.current?.focus();
  }, [menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    menuButton.current?.focus();
  }
  // Pedidos (migración 187): contador en el menú y aviso arriba, solo si la empresa tiene la pantalla.
  const ordersEnabled = canAccessPage(profile, "orders");
  const ordersToday = useOrdersToday(branchId, ordersEnabled);
  const ordersOpenToday = ordersEnabled ? daySummary(ordersToday.today, localDateIso(ordersToday.now), ordersToday.now).open : 0;
  // WhatsApp (migración 217): cuántos mensajes sin leer, en el menú.
  const whatsappUnread = useWhatsAppUnread(canAccessPage(profile, "whatsapp"));
  // Solo desde la PC del dueño o de un administrador: no hace falta que cada caja y cada pestaña le pregunten a ARCA.
  useInvoiceRetry(Boolean(profile?.company_id) && (profile?.role === "owner" || profile?.role === "admin"));
  const allowed = (target: Page) => canAccessPage(profile, target) && !hiddenInBranch(profile, target, branchId) && (target !== "invoicing" || SHOW_INVOICING);
  // Sistema de Reparto (246), Frigorífico (247) y Envasado (249): cada uno su menú. El resto de las empresas, el de siempre.
  const menus = { comercial: navGroups, reparto: repartoNavGroups, frigorifico: frigoNavGroups, envasado: envasadoNavGroups, fiambreria: fiambreriaNavGroups, supermercado: supermercadoNavGroups };
  const visibleGroups = menus[companySystem(profile)]
    .map((group) => ({ ...group, items: group.items.map((item) => visibleItem(item, allowed)).filter((item): item is VisibleItem => item !== null) }))
    .filter((group) => group.items.length > 0);
  const currentItem = visibleGroups.flatMap((group) => group.items).find((item) => item.pages.includes(page));
  const currentTabs = currentItem && currentItem.tabs.length > 1 ? currentItem.tabs : null;
  const currentLabel = currentTabs?.find((t) => t.page === page)?.label ?? currentItem?.label ?? "Patagonia OS";
  function goTo(target: Page) {
    onPageChange(target);
    if (menuOpen) {
      setMenuOpen(false);
      content.current?.focus();
    }
  }
  // Si se pasa a un local donde esta pantalla está escondida (ej. Mostrador en la Planta), va a la primera que tenga.
  const hiddenHere = hiddenInBranch(profile, page, branchId);
  const firstHere = visibleGroups[0]?.items[0]?.page;
  useEffect(() => {
    if (hiddenHere && firstHere) onPageChange(firstHere);
  }, [hiddenHere, firstHere, onPageChange]);

  return (
    <div className={collapseDesktopNav ? "app-shell patagonia-workspace workspace-nav-collapsed" : "app-shell patagonia-workspace"}>
      <button type="button" className="workspace-skip no-print" onClick={() => content.current?.focus()}>
        Ir al contenido
      </button>
      <header className="mobile-topbar no-print">
        <button ref={menuButton} type="button" className="mobile-menu-btn" aria-expanded={menuOpen} aria-controls="workspace-navigation" onClick={() => setMenuOpen(true)} aria-label="Abrir menú">
          <Menu size={22} />
        </button>
        <strong className="mobile-topbar-title">{currentLabel}</strong>
        <span className="mobile-topbar-brand">PATAGONIA OS</span>
      </header>
      {menuOpen && <div className="drawer-backdrop no-print" onClick={closeMenu} />}
      <aside
        id="workspace-navigation"
        className={menuOpen ? "sidebar open" : "sidebar"}
        onKeyDown={(event) => {
          if (menuOpen && event.key === "Escape") {
            event.preventDefault();
            closeMenu();
          }
        }}
      >
        <div>
          <div className="workspace-identity">
            <span className="workspace-symbol" aria-hidden="true"><Mountain size={21} /></span>
            <div className="brand">PATAGONIA OS</div>
            <button
              type="button"
              className="workspace-desktop-menu"
              aria-controls="workspace-navigation-links"
              aria-expanded={!collapseDesktopNav}
              aria-label={desktopMenuLabel}
              title={desktopMenuLabel}
              onClick={() => setCollapseDesktopNav((collapsed) => !collapsed)}
            >
              {collapseDesktopNav ? <Menu size={22} aria-hidden="true" /> : <X size={20} aria-hidden="true" />}
            </button>
            <button type="button" className="workspace-drawer-close" ref={closeButton} onClick={closeMenu} aria-label="Cerrar menú">
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="workspace-account">
            <strong>{profile?.full_name ?? "Usuario"}</strong>
            <div className="workspace-account-meta">
              <span>{roleLabel(profile?.role)}</span>
              {(profile?.role === "owner" || profile?.role === "admin") && profile?.plan && (
                <span className="workspace-plan">Plan {PLAN_LABELS[profilePlan(profile)]}</span>
              )}
            </div>
          </div>
          <BranchSwitcher />
        </div>

        <nav id="workspace-navigation-links" aria-label="Navegación principal">
          {visibleGroups.map((group) => (
            <div key={group.heading ?? "root"} className="nav-group">
              {group.heading && <p className="nav-heading">{group.heading}</p>}
              {group.items.map(({ page: target, label, icon: Icon, pages }) => (
                <button
                  key={target}
                  className={pages.includes(page) ? "nav-item active" : "nav-item"}
                  aria-current={pages.includes(page) ? (page === target ? "page" : "location") : undefined}
                  onClick={() => goTo(target)}
                >
                  <Icon size={19} />
                  {label}
                  {target === "whatsapp" && whatsappUnread > 0 && (
                    <span className="nav-count" aria-label={`${whatsappUnread} mensajes sin leer`}>{whatsappUnread}</span>
                  )}
                  {target === "orders" && ordersOpenToday > 0 && (
                    <span className="nav-count" aria-label={`${ordersOpenToday} pedidos para hoy`}>{ordersOpenToday}</span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer" role="group" aria-labelledby="sidebar-settings-heading">
          <p id="sidebar-settings-heading" className="nav-heading">Configuración</p>
          <BranchSwitcher actions />
          <ChangePasswordForm />
          <button className="nav-item" onClick={() => void signOut()}>
            <LogOut size={19} />
            Salir
          </button>
        </div>
      </aside>

      <main className="main-content" ref={content} tabIndex={-1}>
        <TrialBanner />
        <NewsBanner onPageChange={onPageChange} />
        {ordersEnabled && page !== "orders" && (
          <OrdersAlert today={ordersToday.today} tomorrow={ordersToday.tomorrow} now={ordersToday.now} onOpen={() => onPageChange("orders")} />
        )}
        {currentTabs && (
          <div className="page-tabs no-print" role="tablist" aria-label={currentItem?.label ?? "Vistas de la sección"}>
            {currentTabs.map((t) => (
              <button key={t.page} role="tab" aria-selected={t.page === page} className={t.page === page ? "page-tab active" : "page-tab"} onClick={() => onPageChange(t.page)}>
                {t.label}
              </button>
            ))}
          </div>
        )}
        <TutorialLinks page={page} />
        {children}
      </main>
      {import.meta.env.VITE_HELP_CHAT === "1" && planAllows(profile, "estandar") && <HelpChat />}
    </div>
  );
}
