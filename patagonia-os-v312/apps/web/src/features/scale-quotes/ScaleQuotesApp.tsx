// Lo que ve quien vende balanzas al entrar (migración 296): solo los presupuestos de balanzas, sin empresa ni panel.
import { LogOut } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { AdminThemeRoot } from "../admin/ui/theme";
import { BrandMark, Button, ThemeToggle } from "../admin/ui/components";
import { ScaleQuotes } from "./ScaleQuotes";

export function ScaleQuotesApp() {
  const { signOut } = useAuth();
  return (
    <AdminThemeRoot className="pa-shell">
      <div className="pa-container">
        <header className="pa-topbar">
          <BrandMark suffix="Balanzas" />
          <div className="pa-row">
            <ThemeToggle />
            <Button variant="secondary" icon={LogOut} onClick={() => void signOut()}>Salir</Button>
          </div>
        </header>
        <h1 className="pa-sr-only">Presupuestos de balanzas</h1>
        <ScaleQuotes />
      </div>
    </AdminThemeRoot>
  );
}
