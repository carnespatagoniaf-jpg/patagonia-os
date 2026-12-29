import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isNetworkError, isOfflineCaja, readSnapshot, saveSnapshot, setOfflineReadContext } from "../../lib/offline-caja";
import type { Session, User } from "@supabase/supabase-js";
import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { clearStoredPosReceipt } from "../../lib/pos-receipt-storage";
import { toError } from "../../lib/supabase-error";
import { setCompanyProvince } from "../../lib/consumer-legend";
import { setScaleFeatures } from "../scales/scale-flags";
import { mayManageOwnPassword, STAFF_PASSWORD_HELP } from "./password-policy";

// Salir cierra la sesión SOLO en este navegador. El signOut() de Supabase por defecto es "global": revoca la
// sesión de esa cuenta en todos los equipos. Como en los locales varias cajas/PC/celulares comparten el mismo
// usuario, tocar "Salir" en una dejaba afuera a las demás al renovar el token ("Invalid Refresh Token: Refresh
// Token Not Found" en los registros de producción, 26/11/2026). Lo mismo al rechazar un perfil desactivado.
const LOCAL_SIGN_OUT = { scope: "local" } as const;

export interface UserProfile {
  id: string;
  company_id: string;
  branch_id: string | null;
  full_name: string;
  role: "owner" | "admin" | "manager" | "cashier" | "production" | "readonly" | "accountant";
  active: boolean;
  denied_permissions?: string[];
  /** Plan de la empresa (migración 101). Ver permissions.ts: profilePlan(). */
  plan?: "basico" | "estandar" | "full" | "empresa" | "planta";
  /** Pantallas extra a pedido de esa empresa (migración 143, companies.features). Ver permissions.ts: PAGE_REQUIRED_FEATURE. */
  features?: string[];
  /** Plan Empresa (migración 191): otros locales a su cargo, además de branch_id. Ver BranchProvider. */
  extra_branch_ids?: string[];
}

interface AuthContextValue {
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  passwordRecovery: boolean;
  isPlatformAdmin: boolean;
  /** Vende balanzas (migración 296): sin empresa ni perfil, solo ve los presupuestos de balanzas. */
  isScaleSeller: boolean;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  sendPasswordReset(email: string): Promise<void>;
  canRecoverPassword(): Promise<boolean>;
  updatePassword(newPassword: string): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Modo demostración (sin base). Una compilación de prueba puede entrar con otro rol y pantallas a pedido
// (VITE_DEMO_ROLE / VITE_DEMO_FEATURES / VITE_DEMO_PLAN, ej. la vista previa de un cambio para mostrarlo como lo ve
// la cajera, o una empresa de plan Planta). Sin VITE_DEMO_PLAN cuenta como Full, como siempre.
const DEMO_ROLE = (import.meta.env.VITE_DEMO_ROLE as UserProfile["role"] | undefined) || "owner";
const DEMO_FEATURES = ((import.meta.env.VITE_DEMO_FEATURES as string | undefined) ?? "").split(",").map((f) => f.trim()).filter(Boolean);
const DEMO_PLAN = (import.meta.env.VITE_DEMO_PLAN as UserProfile["plan"] | undefined) || undefined;
const DEMO_PROFILE: UserProfile = {
  id: "demo-user",
  company_id: "demo-company",
  branch_id: "demo-branch",
  full_name: DEMO_ROLE === "owner" ? "Demo" : "Demo cajera",
  role: DEMO_ROLE,
  active: true,
  features: DEMO_FEATURES,
  ...(DEMO_PLAN && { plan: DEMO_PLAN })
};

/** El perfil se cargó bien y dice que este usuario NO puede entrar
 * (desactivado, empresa desactivada, sin perfil y sin ser admin de
 * plataforma) -- único caso donde corresponde cerrar la sesión. Cualquier
 * otro error (401 por una carrera con el token, un corte de red) es
 * transitorio y NO tiene que sacar al usuario del sistema. */
class DefinitiveProfileError extends Error {}

async function canRecoverPassword(): Promise<boolean> {
  if (!supabase) return false;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("No se pudo verificar la sesión de recuperación.");
  const { data: currentProfile, error: profileError } = await supabase.from("profiles")
    .select("role,active").eq("id", userData.user.id).maybeSingle();
  if (profileError) throw toError(profileError);
  if (currentProfile) return currentProfile.active === true && mayManageOwnPassword(currentProfile.role);
  // El administrador de plataforma no tiene perfil y conserva su circuito.
  const { data: platformAdmin, error: adminError } = await supabase.rpc("am_i_platform_admin");
  if (adminError) throw toError(adminError);
  return Boolean(platformAdmin);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfileState] = useState<UserProfile | null>(isSupabaseConfigured ? null : DEMO_PROFILE);
  // Los ajustes de balanza de la empresa (scale-flags.ts) quedan cargados en el mismo momento que el perfil.
  const setProfile = (next: UserProfile | null) => {
    setOfflineReadContext(next);
    setScaleFeatures(next?.features);
    setProfileState(next);
  };
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [isScaleSeller, setIsScaleSeller] = useState(false);
  // signIn() ya llama a loadProfile() directamente; sin esto, el evento
  // SIGNED_IN de onAuthStateChange dispara una segunda llamada en paralelo
  // a la misma consulta, y una de las dos puede volver vacía (visto en
  // producción: mismo usuario, mismo filtro, una respuesta con la fila y
  // la otra sin ninguna). Esta bandera evita la carrera.
  const signingInRef = useRef(false);
  // Para poder saber, dentro del listener de onAuthStateChange (que se
  // registra una sola vez, con closure fijo), si el perfil YA cargado
  // corresponde al usuario de la sesión actual -- leer el estado `profile`
  // ahí adentro daría siempre su valor viejo del montaje inicial.
  const loadedProfileUserIdRef = useRef<string | null>(null);

  const profileRequestRef = useRef(0);
  async function loadProfile(userId: string) {
    if (!supabase) return;
    const request = ++profileRequestRef.current;
    const current = async () => {
      const { data } = await supabase!.auth.getSession();
      return request === profileRequestRef.current && data.session?.user.id === userId;
    };
    // Si el usuario cambió (login con otra cuenta en la misma pestaña, sin
    // pasar por signOut()), limpiar datos de sesión que no están scopeados
    // por empresa -- por ej. el "Último comprobante" de Mostrador, que
    // quedaba pegado de la cuenta anterior (ver pos-receipt-storage.ts).
    if (loadedProfileUserIdRef.current && loadedProfileUserIdRef.current !== userId) clearStoredPosReceipt();
    const PROFILE_COLUMNS = "id,company_id,branch_id,full_name,role,active,denied_permissions";
    let { data, error } = await supabase
      .from("profiles")
      .select(`${PROFILE_COLUMNS},companies(active,plan,features,province)`)
      .eq("id", userId)
      .maybeSingle();
    // Base todavía sin la migración 143 (companies.features): entrar igual, sin pantallas extra.
    if (error && error.code === "42703") {
      ({ data, error } = await supabase
        .from("profiles")
        .select(`${PROFILE_COLUMNS},companies(active,plan)`)
        .eq("id", userId)
        .maybeSingle());
    }
    // Base todavía sin la migración 101 (columna companies.plan): entrar igual,
    // sin plan (cuenta como Full, ver profilePlan). Nunca dejar a nadie afuera por esto.
    if (error && error.code === "42703") {
      ({ data, error } = await supabase
        .from("profiles")
        .select(`${PROFILE_COLUMNS},companies(active)`)
        .eq("id", userId)
        .maybeSingle());
    }

    // Caja sin internet (etapa 5a): sin red, el último perfil guardado en esta PC (solo si la PC lo tiene prendido).
    if (error && isOfflineCaja() && isNetworkError(error)) {
      const snap = await readSnapshot<{ profile: UserProfile; province?: string | null }>(`profile:${userId}`);
      if (!await current()) return;
      if (snap && snap.value.profile.id === userId) {
        setIsPlatformAdmin(false);
        setIsScaleSeller(false);
        setCompanyProvince(snap.value.province ?? undefined);
        setProfile(snap.value.profile);
        loadedProfileUserIdRef.current = userId;
        return;
      }
    }

    if (!await current()) return;
    if (error) throw toError(error);

    if (!data) {
      // Sin fila en profiles: puede ser un platform admin (da de alta
      // clientes nuevos, no pertenece a ninguna empresa) en vez de un
      // usuario sin perfil real.
      const { data: isAdmin, error: adminError } = await supabase.rpc("am_i_platform_admin");
      // Si la consulta falló, no se sabe si es admin -- no es lo mismo que
      // "no es admin", y no tiene que terminar en cerrar la sesión.
      if (adminError) throw toError(adminError);
      if (!await current()) return;
      setIsPlatformAdmin(Boolean(isAdmin));
      setProfile(null);
      // Ni empresa ni admin: puede ser quien vende balanzas (296). Base sin la 296: la función no existe y no es vendedora.
      let seller = false;
      if (!isAdmin) {
        const { data: isSeller, error: sellerError } = await supabase.rpc("am_i_scale_seller");
        if (sellerError && !/am_i_scale_seller|PGRST202|42883/i.test(`${sellerError.code ?? ""} ${sellerError.message ?? ""}`)) throw toError(sellerError);
        seller = !sellerError && Boolean(isSeller);
      }
      setIsScaleSeller(seller);
      if (!isAdmin && !seller) {
        loadedProfileUserIdRef.current = null;
        throw new DefinitiveProfileError("No se encontró tu perfil.");
      }
      // Igual que un usuario común: marcar que ya está cargado, para que
      // un refresh de token no vuelva a pedir todo y arriesgue una falla.
      loadedProfileUserIdRef.current = userId;
      return;
    }

    if (!data.active) throw new DefinitiveProfileError("El usuario está desactivado.");
    type CompanyRow = { active: boolean; plan?: UserProfile["plan"]; features?: string[] | null; province?: string | null };
    const companyRaw = data.companies as unknown as CompanyRow | CompanyRow[] | null;
    const company = Array.isArray(companyRaw) ? companyRaw[0] : companyRaw;
    // Desde la 176b la base no le muestra nada a una empresa dada de baja: si la ficha de la empresa no llega, se toma
    // como desactivada (antes "?? true" la dejaba entrar a un sistema vacío; revisión 30/10/2026).
    const companyActive = data.company_id ? company?.active === true : true;
    if (!companyActive) throw new DefinitiveProfileError("Esta empresa está desactivada.");
    setIsPlatformAdmin(false);
    setIsScaleSeller(false);
    // Leyenda de Orientación al Consumidor en las boletas (Ley 13.987, Provincia de Buenos Aires).
    setCompanyProvince(company?.province);
    // Locales a cargo (plan Empresa, migración 191). Si la consulta falla (base sin la migración), solo su local.
    let extraBranchIds: string[] = [];
    if ((company?.plan === "empresa" || company?.plan === "planta") && data.role !== "owner" && data.role !== "admin") {
      const { data: extra } = await supabase.from("profile_branches").select("branch_id").eq("profile_id", userId);
      extraBranchIds = ((extra ?? []) as Array<{ branch_id: string }>).map((r) => r.branch_id).filter((id) => id !== data.branch_id);
    }
    const loaded: UserProfile = { ...(data as unknown as UserProfile), plan: company?.plan, features: company?.features ?? [], extra_branch_ids: extraBranchIds };
    if (!await current()) return;
    setProfile(loaded);
    loadedProfileUserIdRef.current = userId;
    if (isOfflineCaja()) void saveSnapshot(`profile:${userId}`, { profile: loaded, province: company?.province ?? null });
  }

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setLoading(false);
      return;
    }

    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session);
      if (data.session?.user) await loadProfile(data.session.user.id);
      setLoading(false);
    }).catch(() => setLoading(false));

    async function loadProfileWithRetry(userId: string) {
      const delays = [500, 1500];
      for (let attempt = 0; ; attempt++) {
        try {
          await loadProfile(userId);
          return;
        } catch (err) {
          if (err instanceof DefinitiveProfileError || attempt >= delays.length) throw err;
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
        }
      }
    }

    async function reloadProfileAfterAuthChange(userId: string) {
      try {
        await loadProfileWithRetry(userId);
      } catch (err) {
        // Solo se cierra la sesión si el perfil dice que no puede entrar.
        // Antes CUALQUIER error sacaba al usuario -- y el pedido de perfil
        // hecho ADENTRO del callback de onAuthStateChange salía con la
        // clave anónima (sin la sesión, todavía no aplicada), daba 401 y
        // cerraba la sesión del admin de plataforma al poco de entrar
        // (visto en los registros de producción).
        if (err instanceof DefinitiveProfileError && supabase) await supabase.auth.signOut(LOCAL_SIGN_OUT);
      }
      setLoading(false);
    }

    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === "PASSWORD_RECOVERY") setPasswordRecovery(true);
      if (nextSession?.user.id !== loadedProfileUserIdRef.current) {
        profileRequestRef.current++;
        setOfflineReadContext(null);
      }
      setSession(nextSession);
      if (signingInRef.current) {
        // signIn() está manejando este login directamente; evitar una
        // segunda llamada a loadProfile en paralelo.
        setLoading(false);
        return;
      }
      const user = nextSession?.user;
      // TOKEN_REFRESHED es solo una renovación del token del mismo usuario,
      // y SIGNED_IN también se dispara solo al volver a la pestaña. Si ya
      // tenemos el perfil de ESE usuario cargado, no hace falta pedirlo de
      // nuevo (también vale para el admin de plataforma, que no tiene fila
      // en profiles).
      if ((event === "TOKEN_REFRESHED" || event === "SIGNED_IN") && user && loadedProfileUserIdRef.current === user.id) {
        setLoading(false);
        return;
      }
      setProfile(null);
      if (!user) {
        setLoading(false);
        return;
      }
      // Diferido: llamar a supabase adentro del callback, mientras el
      // cliente todavía tiene tomado el candado de la sesión, hace que el
      // pedido salga sin el token del usuario.
      setTimeout(() => void reloadProfileAfterAuthChange(user.id), 0);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  async function signIn(email: string, password: string) {
    if (!supabase) throw new Error("Supabase todavía no está configurado.");
    setProfile(null);
    signingInRef.current = true;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw toError(error);
      if (!data.user) throw new Error("No se pudo iniciar sesión.");
      try {
        await loadProfile(data.user.id);
      } catch (err) {
        if (err instanceof DefinitiveProfileError) await supabase.auth.signOut(LOCAL_SIGN_OUT);
        throw err;
      }
    } finally {
      signingInRef.current = false;
    }
  }

  async function signOut() {
    profileRequestRef.current++;
    setOfflineReadContext(null);
    if (supabase) await supabase.auth.signOut(LOCAL_SIGN_OUT);
    setSession(null);
    setProfile(null);
    loadedProfileUserIdRef.current = null;
    setPasswordRecovery(false);
    setIsPlatformAdmin(false);
    setIsScaleSeller(false);
    clearStoredPosReceipt();
  }

  async function sendPasswordReset(email: string) {
    if (!supabase) throw new Error("Supabase todavía no está configurado.");
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin
    });
    if (error) throw toError(error);
  }

  async function updatePassword(newPassword: string) {
    if (!supabase) throw new Error("Supabase todavía no está configurado.");
    if (!await canRecoverPassword()) throw new Error(STAFF_PASSWORD_HELP);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw toError(error);
    setPasswordRecovery(false);
  }

  const value = useMemo<AuthContextValue>(() => ({
    loading,
    session,
    user: session?.user ?? null,
    profile,
    passwordRecovery,
    isPlatformAdmin,
    isScaleSeller,
    signIn,
    signOut,
    sendPasswordReset,
    canRecoverPassword,
    updatePassword
  }), [loading, session, profile, passwordRecovery, isPlatformAdmin, isScaleSeller]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth debe usarse dentro de AuthProvider");
  return value;
}
