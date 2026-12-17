// Panel → Balanzas → Vendedoras: el admin crea el usuario de quien vende balanzas (Laura) y se lo pasa.
import { useCallback, useEffect, useState } from "react";
import { Copy, Pencil, Save, Trash2, UserPlus, X } from "lucide-react";
import { Alert, Button, Card, Field, Input, useConfirm } from "../admin/ui/components";
import { createSeller, listSellers, removeSeller, updateSeller, type ScaleSeller } from "./scale-quotes-service";

const APP_URL = "https://app.patagoniasystem.com.ar";

export function sellerWelcome(fullName: string, email: string, tempPassword: string) {
  const first = fullName.trim().split(/\s+/)[0] || "";
  return `Hola ${first}! Ya tenés tu usuario para los presupuestos de balanzas.\n\nEntrá en ${APP_URL}\nMail: ${email}\nContraseña: ${tempPassword}\n\nCuando entres te conviene cambiar la contraseña.`;
}

export function SellersCard({ onError }: { onError: (msg: string) => void }) {
  const [sellers, setSellers] = useState<ScaleSeller[]>([]);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ fullName: string; email: string; tempPassword: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [ask, confirmDialog] = useConfirm();
  // Edición del nombre y el celular (salen en el PDF y en el mensaje de WhatsApp).
  const [edit, setEdit] = useState<{ userId: string; fullName: string; phone: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const reload = useCallback(() => listSellers().then(setSellers).catch((e) => onError(e instanceof Error ? e.message : "No se pudo leer la lista.")), [onError]);
  useEffect(() => { void reload(); }, [reload]);

  async function create() {
    if (!fullName.trim()) return onError("Falta el nombre.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return onError("El mail no es válido.");
    setBusy(true);
    try {
      const r = await createSeller({ fullName: fullName.trim(), email: email.trim(), phone: phone.trim() });
      setCreated({ fullName: fullName.trim(), email: r.email, tempPassword: r.tempPassword });
      setCopied(false);
      setFullName(""); setEmail(""); setPhone("");
      await reload();
    } catch (e) {
      onError(e instanceof Error ? e.message : "No se pudo crear el usuario.");
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit() {
    if (!edit) return;
    if (!edit.fullName.trim()) return onError("Falta el nombre.");
    setSavingEdit(true);
    try {
      await updateSeller(edit.userId, edit.fullName, edit.phone);
      setEdit(null);
      await reload();
    } catch (e) {
      onError(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function remove(s: ScaleSeller) {
    const ok = await ask({ title: `¿Sacarle el acceso a ${s.fullName}?`, message: "Ya no va a poder entrar. Los presupuestos que hizo quedan guardados.", confirmLabel: "Sacar acceso", danger: true });
    if (!ok) return;
    try {
      await removeSeller(s.userId);
      await reload();
    } catch (e) {
      onError(e instanceof Error ? e.message : "No se pudo sacar el acceso.");
    }
  }

  return (
    <Card title="Vendedoras de balanzas" subtitle="Entran con su usuario y ven solo los presupuestos de balanzas: ni clientes, ni cobros, ni finanzas.">
      {created && (
        <Alert tone="ok" title={`Listo. Mandale estos datos a ${created.fullName.split(/\s+/)[0]}`} onClose={() => setCreated(null)}>
          <pre className="sq-welcome">{sellerWelcome(created.fullName, created.email, created.tempPassword)}</pre>
          <Button size="sm" variant="secondary" icon={Copy} onClick={() => { void navigator.clipboard?.writeText(sellerWelcome(created.fullName, created.email, created.tempPassword)); setCopied(true); }}>
            {copied ? "¡Copiado!" : "Copiar mensaje"}
          </Button>
        </Alert>
      )}

      {sellers.length > 0 && (
        <ul className="sq-sellers">
          {sellers.map((s) => (
            <li key={s.userId}>
              {edit?.userId === s.userId ? (
                <div className="sq-seller-edit">
                  <Field label="Nombre (sale en el PDF)">{(id) => <Input id={id} value={edit.fullName} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} autoFocus />}</Field>
                  <Field label="Celular">{(id) => <Input id={id} value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />}</Field>
                  <span className="pa-muted">{s.email}</span>
                  <div className="pa-row">
                    <Button size="sm" icon={Save} loading={savingEdit} disabled={savingEdit} onClick={() => void saveEdit()}>Guardar</Button>
                    <Button size="sm" variant="ghost" icon={X} disabled={savingEdit} onClick={() => setEdit(null)}>Cancelar</Button>
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    <strong>{s.fullName}</strong>
                    <span>{[s.email, s.phone].filter(Boolean).join(" · ")}</span>
                  </div>
                  <div className="pa-row">
                    <Button size="sm" variant="secondary" icon={Pencil} onClick={() => setEdit({ userId: s.userId, fullName: s.fullName, phone: s.phone ?? "" })}>Editar</Button>
                    <Button size="sm" variant="ghost" icon={Trash2} onClick={() => void remove(s)}>Sacar acceso</Button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="sq-seller-form">
        <Field label="Nombre y apellido">{(id) => <Input id={id} value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Laura Pérez" />}</Field>
        <Field label="Mail (con el que va a entrar)">{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="laura@gmail.com" />}</Field>
        <Field label="Celular (sale en el PDF)">{(id) => <Input id={id} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="11 7672-8221" />}</Field>
        <Button icon={UserPlus} onClick={() => void create()} disabled={busy}>{busy ? "Creando…" : "Crear usuario"}</Button>
      </div>
      {confirmDialog}
    </Card>
  );
}
