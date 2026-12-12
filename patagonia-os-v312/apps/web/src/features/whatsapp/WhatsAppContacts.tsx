import { Fragment, useEffect, useMemo, useState } from "react";
import { downloadCsv, toCsv } from "../../lib/csv";
import { isSupabaseConfigured } from "../../lib/supabase";
import { listCustomers } from "../customers/customers-service";
import { contactName, contactsVcf, formatPhone, matchesContact } from "./whatsapp-logic";
import { listContacts, saveContact, type WaContact } from "./whatsapp-service";

// Base de contactos de WhatsApp (migración 217): todos los que le escribieron al local, con el nombre que les pone el
// local, notas y el cliente de Clientes. Se baja en Excel (CSV) o en un archivo para importar en el celular (.vcf).

const day = (iso: string) => new Date(iso).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", year: "2-digit" });
const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);

function downloadText(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function WhatsAppContacts({ onOpenChat }: { onOpenChat(contactId: string): void }) {
  const [contacts, setContacts] = useState<WaContact[]>([]);
  const [customers, setCustomers] = useState<{ id: string; name: string }[] | null>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", notes: "", customerId: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function reload() {
    try {
      setContacts(await listContacts());
    } catch (err) {
      setError(errorText(err, "No se pudieron leer los contactos"));
    }
  }

  useEffect(() => {
    void reload();
    // Clientes para vincular. Si la persona no los puede ver (o el plan no tiene Clientes), no se ofrece.
    if (!isSupabaseConfigured) {
      setCustomers([]);
      return;
    }
    listCustomers()
      .then((list) => setCustomers(list.map((c) => ({ id: c.id, name: c.name }))))
      .catch(() => setCustomers(null));
  }, []);

  const customerName = useMemo(() => new Map((customers ?? []).map((c) => [c.id, c.name])), [customers]);
  const visible = useMemo(() => contacts.filter((c) => matchesContact(c, search)), [contacts, search]);

  function startEdit(c: WaContact) {
    setEditing(c.id);
    setForm({ name: c.savedName ?? c.profileName ?? "", notes: c.notes ?? "", customerId: c.customerId ?? "" });
    setError(null);
    setMessage(null);
  }

  async function save(c: WaContact) {
    setSaving(true);
    setError(null);
    try {
      await saveContact({ id: c.id, name: form.name, notes: form.notes, customerId: form.customerId || null });
      setEditing(null);
      setMessage("Contacto guardado");
      await reload();
    } catch (err) {
      setError(errorText(err, "No se pudo guardar"));
    } finally {
      setSaving(false);
    }
  }

  function exportCsv() {
    downloadCsv(
      "contactos-whatsapp.csv",
      toCsv(
        ["Nombre", "Teléfono", "Nombre en WhatsApp", "Notas", "Cliente", "Primer mensaje", "Último mensaje", "Mensajes"],
        visible.map((c) => [
          contactName(c),
          `+${c.waId}`,
          c.profileName ?? "",
          c.notes ?? "",
          c.customerId ? customerName.get(c.customerId) ?? "" : "",
          day(c.firstMessageAt),
          day(c.lastMessageAt),
          c.messagesIn
        ])
      )
    );
  }

  return (
    <section className="panel">
      <div className="row-actions" style={{ justifyContent: "space-between", flexWrap: "wrap", marginBottom: 10 }}>
        <input placeholder="Buscar por nombre, notas o teléfono" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 340 }} />
        <div className="row-actions">
          <button className="secondary" onClick={exportCsv} disabled={visible.length === 0}>Bajar Excel</button>
          <button className="secondary" onClick={() => downloadText("contactos-whatsapp.vcf", contactsVcf(visible), "text/vcard")} disabled={visible.length === 0}>
            Bajar para el celular
          </button>
        </div>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        {contacts.length} contactos. Cada persona que le escribe al WhatsApp del local queda guardada acá. "Bajar para el celular" arma un archivo que se
        abre en el celular (o en Google Contactos) para agendarlos.
      </p>
      {message && <div className="message">{message}</div>}
      {error && <div className="message warning">{error}</div>}

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Teléfono</th>
              <th className="hide-sm">Notas</th>
              {customers && <th className="hide-md">Cliente</th>}
              <th className="hide-sm">Desde</th>
              <th>Último</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((c) => (
              <Fragment key={c.id}>
                <tr>
                  <td>
                    {contactName(c)}
                    {c.savedName && c.profileName && c.savedName !== c.profileName && <span className="cell-sub">En WhatsApp: {c.profileName}</span>}
                  </td>
                  <td>{formatPhone(c.waId)}</td>
                  <td className="hide-sm">{c.notes}</td>
                  {customers && <td className="hide-md">{c.customerId ? customerName.get(c.customerId) ?? "—" : ""}</td>}
                  <td className="hide-sm">{day(c.firstMessageAt)}</td>
                  <td>
                    {day(c.lastMessageAt)}
                    <span className="cell-sub">{c.messagesIn} mensajes</span>
                  </td>
                  <td>
                    <div className="row-actions">
                      <button className="secondary" onClick={() => onOpenChat(c.id)}>Chat</button>
                      <button className="secondary" onClick={() => (editing === c.id ? setEditing(null) : startEdit(c))}>Editar</button>
                    </div>
                  </td>
                </tr>
                {editing === c.id && (
                  <tr className="row-editor">
                    <td colSpan={customers ? 7 : 6}>
                      <div className="form-grid">
                        <label>
                          Nombre
                          <input value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                        </label>
                        {customers && customers.length > 0 && (
                          <label>
                            Cliente de Clientes
                            <select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
                              <option value="">Ninguno</option>
                              {customers.map((cu) => (
                                <option key={cu.id} value={cu.id}>{cu.name}</option>
                              ))}
                            </select>
                          </label>
                        )}
                        <label style={{ gridColumn: "1 / -1" }}>
                          Notas
                          <textarea rows={2} maxLength={500} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                        </label>
                      </div>
                      <div className="form-actions">
                        <button className="secondary" onClick={() => setEditing(null)}>Cancelar</button>
                        <button onClick={() => void save(c)} disabled={saving}>{saving ? "Guardando…" : "Guardar"}</button>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {contacts.length > 0 && visible.length === 0 && <p className="muted">Nadie coincide con la búsqueda.</p>}
    </section>
  );
}
