import { useEffect, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { PasswordInput } from "../../components/PasswordInput";
import { useAuth } from "./AuthProvider";
import { STAFF_PASSWORD_HELP } from "./password-policy";

export function ResetPassword() {
  const { canRecoverPassword, signOut, updatePassword } = useAuth();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [verificationError, setVerificationError] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void canRecoverPassword().then((result) => {
      if (!cancelled) setAllowed(result);
    }).catch(() => {
      if (!cancelled) setVerificationError(true);
    });
    return () => { cancelled = true; };
  }, [canRecoverPassword]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    if (allowed !== true) {
      setMessage(STAFF_PASSWORD_HELP);
      return;
    }
    if (password.length < 6) {
      setMessage("La contraseña tiene que tener al menos 6 caracteres.");
      return;
    }
    if (password !== confirm) {
      setMessage("Las contraseñas no coinciden.");
      return;
    }
    setBusy(true);
    try {
      await updatePassword(password);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo actualizar la contraseña.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-card">
        <div className="login-logo"><LockKeyhole /></div>
        <p className="eyebrow">PATAGONIA OS</p>
        <h1>{allowed === false ? "Pedí una contraseña nueva" : "Elegí una contraseña nueva"}</h1>
        {allowed === true && <p className="muted">A partir de ahora, ingresá con esta contraseña.</p>}

        {allowed === null && !verificationError && <p>Verificando tu cuenta…</p>}
        {verificationError && <p className="message warning">No se pudo verificar tu cuenta. Volvé a abrir el enlace o intentá más tarde.</p>}
        {allowed === false && <><p className="message warning">{STAFF_PASSWORD_HELP}</p><button className="login-link-button" onClick={() => void signOut()}>Volver a iniciar sesión</button></>}

        {allowed === true && <form onSubmit={submit}>
          <label>
            Contraseña nueva
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Contraseña nueva" autoComplete="new-password" required minLength={6} />
          </label>
          <label>
            Confirmar contraseña
            <PasswordInput value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirmar contraseña" autoComplete="new-password" required minLength={6} />
          </label>
          <button className="charge-button" disabled={busy}>
            {busy ? "Guardando…" : "Guardar contraseña"}
          </button>
        </form>}

        {message && <div className="message warning">{message}</div>}
      </section>
    </main>
  );
}
