import { useState } from "react";
import { LockKeyhole } from "lucide-react";
import { PasswordInput } from "../../components/PasswordInput";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useAuth } from "./AuthProvider";
import { authErrorText } from "../../lib/auth-errors";
import { STAFF_PASSWORD_HELP } from "./password-policy";

export function Login() {
  const { signIn, sendPasswordReset } = useAuth();
  const [mode, setMode] = useState<"login" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await signIn(email, password);
    } catch (error) {
      setMessage(authErrorText(error, "No se pudo iniciar sesión."));
    } finally {
      setBusy(false);
    }
  }

  async function submitForgot(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await sendPasswordReset(email);
      setMessage("Revisá tu correo. Si sos empleado, pedile una contraseña nueva al dueño o administrador.");
    } catch (error) {
      setMessage(authErrorText(error, "No se pudo enviar el mail."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-card">
        <div className="login-logo"><LockKeyhole /></div>
        <p className="eyebrow">PATAGONIA OS</p>
        <h1>{mode === "login" ? "Iniciar sesión" : "Restablecer contraseña"}</h1>
        <p className="muted">
          {mode === "login" ? "Ingresá con tu usuario de Carnes Patagonia." : `Si sos titular o administrador, ingresá tu email para recuperar el acceso. Si sos empleado, ${STAFF_PASSWORD_HELP.toLowerCase()}`}
        </p>

        {!isSupabaseConfigured && (
          <div className="message warning">
            Falta configurar VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.
          </div>
        )}

        {mode === "login" ? (
          <form onSubmit={submit}>
            <label>
              Email
              <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required />
            </label>
            <label>
              Contraseña
              <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
            <button className="charge-button" disabled={busy || !isSupabaseConfigured}>
              {busy ? "Ingresando…" : "Entrar"}
            </button>
          </form>
        ) : (
          <form onSubmit={submitForgot}>
            <label>
              Email
              <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required />
            </label>
            <button className="charge-button" disabled={busy || !isSupabaseConfigured}>
              {busy ? "Enviando…" : "Enviar link"}
            </button>
          </form>
        )}

        <button
          className="login-link-button"
          onClick={() => { setMode(mode === "login" ? "forgot" : "login"); setMessage(""); }}
        >
          {mode === "login" ? "¿Olvidaste tu contraseña?" : "Volver a iniciar sesión"}
        </button>

        {message && <div className="message warning">{message}</div>}
      </section>
    </main>
  );
}
