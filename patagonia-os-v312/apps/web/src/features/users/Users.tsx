import { Fragment, useEffect, useRef, useState } from "react";
import { PasswordInput } from "../../components/PasswordInput";
import { useActiveBranch } from "../branches/BranchProvider";
import { PERMISSION_LABELS, planAllows, rolePermissions, type Permission } from "../auth/permissions";
import { useAuth } from "../auth/AuthProvider";
import { useUsers } from "./useUsers";
import { listProfileBranches, setProfileBranches, type CompanyUser, type CreateStaffUserResult, type ResetStaffPasswordResult, type StaffRole } from "./users-service";

/** Papeles que pueden tener varios locales a cargo (plan Empresa). Dueño, administrador y contador ya ven todos. */
const MULTI_BRANCH_ROLES: StaffRole[] = ["manager", "cashier", "production", "readonly"];

const ASSIGNABLE_ROLES: StaffRole[] = ["admin", "manager", "cashier", "production", "readonly", "accountant"];

const ROLE_LABELS: Record<StaffRole, string> = {
  owner: "Dueño",
  admin: "Administrador",
  manager: "Encargado",
  cashier: "Cajero/a",
  production: "Producción",
  readonly: "Solo lectura",
  accountant: "Contador (solo mira lo contable)"
};

interface Draft {
  email: string;
  fullName: string;
  role: StaffRole;
  branchId: string;
}

function emptyDraft(defaultBranchId: string): Draft {
  return { email: "", fullName: "", role: "cashier", branchId: defaultBranchId };
}

function randomPassword() {
  return crypto.randomUUID().slice(0, 10);
}

export function Users() {
  const { branches } = useActiveBranch();
  const { profile } = useAuth();
  const { users, loading, error, create, update, remove, resetPassword } = useUsers();

  const [message, setMessage] = useState("");
  const [showNewForm, setShowNewForm] = useState(false);
  const [newDraft, setNewDraft] = useState<Draft>(emptyDraft(branches[0]?.id ?? ""));
  const [newPassword, setNewPassword] = useState(randomPassword());
  const [lastCreated, setLastCreated] = useState<CreateStaffUserResult | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [passwordTarget, setPasswordTarget] = useState<CompanyUser | null>(null);
  const [passwordResult, setPasswordResult] = useState<ResetStaffPasswordResult | null>(null);
  const [chosenPassword, setChosenPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const passwordBusyRef = useRef(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft & { active: boolean; deniedPermissions: string[]; extraBranchIds: string[] }>({
    ...emptyDraft(""),
    active: true,
    deniedPermissions: [],
    extraBranchIds: []
  });
  // Locales a cargo (plan Empresa, migración 191).
  const empresa = planAllows(profile, "empresa");
  const [extraBranches, setExtraBranches] = useState<Map<string, string[]>>(new Map());
  useEffect(() => {
    if (empresa) void listProfileBranches().then(setExtraBranches);
  }, [empresa, users]);
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? "";

  function openNewForm() {
    setNewDraft(emptyDraft(branches[0]?.id ?? ""));
    setNewPassword(randomPassword());
    setShowNewForm(true);
    setLastCreated(null);
  }

  async function handleCreate() {
    try {
      if (!newDraft.email.trim()) throw new Error("Ingresá un email.");
      if (!newDraft.fullName.trim()) throw new Error("Ingresá un nombre.");
      if (!newDraft.branchId) throw new Error("Elegí una sucursal.");
      if (newPassword.length < 8) throw new Error("La contraseña tiene que tener al menos 8 caracteres.");

      const result = await create({
        email: newDraft.email.trim(),
        fullName: newDraft.fullName.trim(),
        role: newDraft.role,
        branchId: newDraft.branchId,
        password: newPassword
      });
      setLastCreated(result);
      setShowNewForm(false);
      setMessage("");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo crear el usuario.");
    }
  }

  function startEdit(user: CompanyUser) {
    setEditingId(user.id);
    setEditDraft({
      email: "",
      fullName: user.fullName,
      role: (user.role === "owner" ? "admin" : user.role) as StaffRole,
      branchId: user.branchId ?? branches[0]?.id ?? "",
      active: user.active,
      deniedPermissions: user.deniedPermissions,
      extraBranchIds: extraBranches.get(user.id) ?? []
    });
  }

  function toggleDeniedPermission(permission: Permission, allowed: boolean) {
    setEditDraft((current) => ({
      ...current,
      deniedPermissions: allowed
        ? current.deniedPermissions.filter((p) => p !== permission)
        : [...current.deniedPermissions, permission]
    }));
  }

  /** A diferencia de marcarlo "Inactivo" (que preserva el historial), esto
   * borra el login de verdad -- solo funciona si el usuario nunca tuvo
   * actividad real (el servidor lo rechaza solo si ya vendió algo, abrió
   * un turno, etc.), así que puede fallar con un mensaje claro. La
   * confirmación es una fila propia en la tabla, no window.confirm(): un
   * navegador puede llegar a suprimir esos diálogos nativos sin avisar
   * (por ejemplo, después de tildar "no volver a preguntar" en otro), y
   * ahí "Borrar" parece no hacer nada. */
  async function handleConfirmDelete(user: CompanyUser) {
    setDeleteBusy(true);
    try {
      await remove(user.id);
      setConfirmDeleteId(null);
      setMessage("Usuario eliminado.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo eliminar el usuario.");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function handleUpdate() {
    try {
      if (!editingId) return;
      if (!editDraft.fullName.trim()) throw new Error("Ingresá un nombre.");
      if (!editDraft.branchId) throw new Error("Elegí una sucursal.");

      await update({
        id: editingId,
        fullName: editDraft.fullName.trim(),
        role: editDraft.role,
        branchId: editDraft.branchId,
        active: editDraft.active,
        deniedPermissions: editDraft.deniedPermissions
      });
      const before = (extraBranches.get(editingId) ?? []).slice().sort().join(",");
      const after = MULTI_BRANCH_ROLES.includes(editDraft.role) ? editDraft.extraBranchIds.filter((id) => id !== editDraft.branchId) : [];
      if (empresa && after.slice().sort().join(",") !== before) {
        await setProfileBranches(editingId, after);
        setExtraBranches(await listProfileBranches());
      }
      setEditingId(null);
      setMessage(editDraft.active ? "Usuario actualizado." : "Usuario desactivado (sigue en la lista, marcado Inactivo, para no perder su historial).");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo actualizar el usuario.");
    }
  }

  function closePasswordPanel() {
    if (passwordBusyRef.current) return;
    setPasswordTarget(null);
    setPasswordResult(null);
    setChosenPassword("");
    setPasswordConfirmation("");
    setPasswordError("");
  }

  function openPasswordPanel(user: CompanyUser) {
    if (passwordBusyRef.current) return;
    setPasswordTarget(user);
    setPasswordResult(null);
    setChosenPassword("");
    setPasswordConfirmation("");
    setPasswordError("");
  }

  async function handleResetPassword() {
    if (!passwordTarget || passwordBusyRef.current || passwordResult) return;
    if (chosenPassword.length < 12 || chosenPassword.length > 128 ||
      !/[a-z]/.test(chosenPassword) || !/[A-Z]/.test(chosenPassword) || !/[0-9]/.test(chosenPassword) || !/[^A-Za-z0-9]/.test(chosenPassword)) {
      setPasswordError("Usá entre 12 y 128 caracteres, con mayúscula, minúscula, número y símbolo.");
      return;
    }
    if (chosenPassword !== passwordConfirmation) {
      setPasswordError("Las contraseñas no coinciden.");
      return;
    }
    passwordBusyRef.current = true;
    setPasswordBusy(true);
    setPasswordError("");
    try {
      const result = await resetPassword(passwordTarget.id, chosenPassword);
      if (result.actualPassword) setChosenPassword(result.actualPassword);
      setPasswordResult(result);
      setPasswordConfirmation("");
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : "No se pudo cambiar la contraseña.");
    } finally {
      passwordBusyRef.current = false;
      setPasswordBusy(false);
    }
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">USUARIOS</p>
          <h1>Accesos al sistema</h1>
          <p className="muted">Quién puede entrar, con qué rol y en qué sucursal — a medida que sumes locales, dales de alta acá.</p>
        </div>
      </header>

      {message && <div className="message">{message}</div>}
      {error && <div className="message warning">{error}</div>}

      {lastCreated && (
        <div className="message" style={{ borderColor: "#2f9e44" }}>
          Usuario creado para <strong>{lastCreated.email}</strong>. Pasale ese email y la contraseña que le pusiste para que entre.
          {" "}
          <button className="secondary" onClick={() => setLastCreated(null)}>Listo</button>
        </div>
      )}

      <section className="panel">
        <div className="panel-title">
          <h2>Usuarios</h2>
          <span>{loading ? "Cargando…" : `${users.length} usuarios`}</span>
        </div>

        <table className="data-table">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Rol</th>
              <th>Sucursal</th>
              <th>Estado</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <Fragment key={user.id}>
                <tr>
                  {editingId === user.id ? (
                    <>
                      <td><input value={editDraft.fullName} onChange={(e) => setEditDraft({ ...editDraft, fullName: e.target.value })} /></td>
                      <td>
                        <select
                          value={editDraft.role}
                          disabled={user.id === profile?.id}
                          title={user.id === profile?.id ? "Tu propio rol lo cambia otro administrador o el dueño" : undefined}
                          onChange={(e) => setEditDraft({ ...editDraft, role: e.target.value as StaffRole })}>
                          {ASSIGNABLE_ROLES.map((r) => (
                            <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select value={editDraft.branchId} onChange={(e) => setEditDraft({ ...editDraft, branchId: e.target.value })}>
                          {branches.map((b) => (
                            <option key={b.id} value={b.id}>{b.name}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select value={editDraft.active ? "1" : "0"} disabled={user.id === profile?.id} onChange={(e) => setEditDraft({ ...editDraft, active: e.target.value === "1" })}>
                          <option value="1">Activo</option>
                          <option value="0">Inactivo</option>
                        </select>
                      </td>
                      <td>
                        <button onClick={handleUpdate}>Guardar</button>{" "}
                        <button className="secondary" onClick={() => setEditingId(null)}>Cancelar</button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{user.fullName}</td>
                      <td>
                        {ROLE_LABELS[user.role]}
                        {user.isAccountHolder && <span className="cell-sub">Titular de la cuenta</span>}
                      </td>
                      <td>
                        {user.branchName ?? "—"}
                        {(extraBranches.get(user.id) ?? []).length > 0 && (
                          <span className="cell-sub">también {(extraBranches.get(user.id) ?? []).map(branchName).filter(Boolean).join(", ")}</span>
                        )}
                      </td>
                      <td>{user.active ? "Activo" : "Inactivo"}</td>
                      <td>
                        {user.active && (profile?.role === "owner" || profile?.role === "admin") && (user.role !== "owner" || profile.role === "owner") && (!user.isAccountHolder || user.id === profile.id) && (
                          <><button className="secondary" disabled={passwordBusy} onClick={() => openPasswordPanel(user)}>Asignar nueva contraseña</button>{" "}</>
                        )}
                        {user.isAccountHolder && user.id !== profile?.id ? (
                          <span className="muted" style={{ fontSize: 13 }}>Solo lo cambia el titular</span>
                        ) : user.role !== "owner" && (
                          confirmDeleteId === user.id ? (
                            <>
                              <span className="muted" style={{ fontSize: 13, marginRight: 6 }}>¿Seguro? No se puede deshacer.</span>
                              <button className="danger" disabled={deleteBusy} onClick={() => handleConfirmDelete(user)}>
                                {deleteBusy ? "Eliminando…" : "Sí, borrar"}
                              </button>{" "}
                              <button className="secondary" disabled={deleteBusy} onClick={() => setConfirmDeleteId(null)}>Cancelar</button>
                            </>
                          ) : (
                            <>
                              <button className="secondary" onClick={() => startEdit(user)}>Editar</button>{" "}
                              {user.id !== profile?.id && (
                                <button className="danger" onClick={() => setConfirmDeleteId(user.id)}>Borrar</button>
                              )}
                            </>
                          )
                        )}
                      </td>
                    </>
                  )}
                </tr>
                {passwordTarget?.id === user.id && (
                  <tr>
                    <td colSpan={5} style={{ background: "#f4f7fb" }}>
                      <strong>Contraseña de {user.fullName}</strong>
                      <p className="muted" style={{ margin: "6px 0" }}>
                        {ROLE_LABELS[user.role]} · {user.branchName ?? "Sin sucursal"} · ID {user.id}
                      </p>
                      {passwordResult ? (
                        <>
                          <p>{passwordResult.usedChosenPassword
                            ? `La contraseña elegida se asignó a ${user.fullName}. Entregásela; se muestra solo hasta que cierres este aviso.`
                            : "La función de Supabase todavía usa la versión anterior: generó otra contraseña. La que elegiste NO se aplicó. Entregá la que aparece abajo y actualizá la función."}</p>
                          <code style={{ display: "inline-block", padding: 8, overflowWrap: "anywhere" }}>{chosenPassword}</code>
                          {passwordResult.warning && <p className="message warning" role="alert">{passwordResult.warning}</p>}
                          <div><button className="secondary" onClick={closePasswordPanel}>Cerrar y ocultar contraseña</button></div>
                        </>
                      ) : (
                        <>
                          <p>Elegí una contraseña nueva para esta persona. La anterior dejará de servir.</p>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                            <PasswordInput autoComplete="off" aria-label="Contraseña nueva" placeholder="Contraseña nueva" value={chosenPassword} onChange={(e) => setChosenPassword(e.target.value)} disabled={passwordBusy} />
                            <PasswordInput autoComplete="off" aria-label="Confirmar contraseña nueva" placeholder="Confirmar contraseña" value={passwordConfirmation} onChange={(e) => setPasswordConfirmation(e.target.value)} disabled={passwordBusy} />
                          </div>
                          <p className="muted" style={{ margin: "0 0 8px" }}>12 a 128 caracteres, con mayúscula, minúscula, número y símbolo.</p>
                          {passwordError && <p className="message warning" role="alert">{passwordError}</p>}
                          <button disabled={passwordBusy} onClick={handleResetPassword}>{passwordBusy ? "Cambiando contraseña…" : "Confirmar cambio"}</button>{" "}
                          <button className="secondary" disabled={passwordBusy} onClick={closePasswordPanel}>Cancelar</button>
                        </>
                      )}
                    </td>
                  </tr>
                )}
                {editingId === user.id && empresa && MULTI_BRANCH_ROLES.includes(editDraft.role) && branches.length > 1 && (
                  <tr>
                    <td colSpan={5} style={{ background: "#f4f7fb" }}>
                      <p className="muted" style={{ margin: "4px 0 8px" }}>
                        Locales a cargo de {editDraft.fullName || "esta persona"}, además de {branchName(editDraft.branchId) || "su local"}: los elige arriba, en el selector de sucursal, y solo ve esos.
                      </p>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px" }}>
                        {branches
                          .filter((b) => b.id !== editDraft.branchId)
                          .map((b) => (
                            <label key={b.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                              <input
                                type="checkbox"
                                checked={editDraft.extraBranchIds.includes(b.id)}
                                onChange={(e) =>
                                  setEditDraft((d) => ({
                                    ...d,
                                    extraBranchIds: e.target.checked ? [...d.extraBranchIds, b.id] : d.extraBranchIds.filter((id) => id !== b.id)
                                  }))
                                }
                              />
                              {b.name}
                            </label>
                          ))}
                      </div>
                    </td>
                  </tr>
                )}
                {editingId === user.id && planAllows(profile, "full") && (
                  <tr>
                    <td colSpan={5} style={{ background: "#f8f5f2" }}>
                      <p className="muted" style={{ margin: "4px 0 8px" }}>
                        {user.id === profile?.id
                          ? "Lo que ves vos no se cambia desde tu propio usuario (así nadie se deja afuera sin querer): lo cambia otro administrador o el dueño."
                          : `Qué puede ver ${editDraft.fullName || "esta persona"} (destildá para ocultarle algo puntual, sin cambiarle el rol):`}
                      </p>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px" }}>
                        {rolePermissions[editDraft.role]
                          .filter((p): p is Permission => p !== "*")
                          .map((permission) => (
                            <label key={permission} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                              <input
                                type="checkbox"
                                checked={!editDraft.deniedPermissions.includes(permission)}
                                disabled={user.id === profile?.id}
                                onChange={(e) => toggleDeniedPermission(permission, e.target.checked)}
                              />
                              {PERMISSION_LABELS[permission]}
                            </label>
                          ))}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {users.length === 0 && !loading && <p className="muted">Todavía no hay usuarios cargados.</p>}

        {showNewForm ? (
          <div className="cash-banner-form" style={{ flexWrap: "wrap", marginTop: 16 }}>
            <input placeholder="Email" value={newDraft.email} onChange={(e) => setNewDraft({ ...newDraft, email: e.target.value })} />
            <input placeholder="Nombre" value={newDraft.fullName} onChange={(e) => setNewDraft({ ...newDraft, fullName: e.target.value })} />
            <input
              placeholder="Contraseña (mínimo 8 caracteres)"
              title="Que no sea una contraseña común (12345678, carnes123…): el sistema las rechaza. Ej.: Patagonia.Caja.2026"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              style={{ width: 220 }}
            />
            <select value={newDraft.role} onChange={(e) => setNewDraft({ ...newDraft, role: e.target.value as StaffRole })}>
              {ASSIGNABLE_ROLES.map((r) => (
                <option key={r} value={r}>{ROLE_LABELS[r]}</option>
              ))}
            </select>
            <select value={newDraft.branchId} onChange={(e) => setNewDraft({ ...newDraft, branchId: e.target.value })}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
            <button onClick={handleCreate}>Crear usuario</button>
            <button className="secondary" onClick={() => setShowNewForm(false)}>Cancelar</button>
          </div>
        ) : (
          <button className="secondary" style={{ marginTop: 16 }} onClick={openNewForm}>
            + Nuevo usuario
          </button>
        )}
      </section>
    </>
  );
}
