// Prueba controlada de la función desplegada en staging. Crea dos cuentas
// descartables y las elimina al terminar. Nunca imprime claves ni tokens.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const envFile = readFileSync(new URL('../../apps/web/.env', import.meta.url), 'utf8');
const readEnv = (key) => envFile.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const url = readEnv('VITE_SUPABASE_URL');
const key = readEnv('VITE_SUPABASE_ANON_KEY');
if (new URL(url).hostname !== 'loquhcwsvsbqpinefxcc.supabase.co' || !key) throw new Error('Solo staging.');
if (process.env.ALLOW_STAGING_DISPOSABLE_ACCOUNT !== 'yes' || !process.env.STAGING_OWNER_EMAIL ||
    !process.env.STAGING_OWNER_PASSWORD || !process.env.STAGING_RECOVERY_INBOX) throw new Error('Faltan variables de prueba.');
const makeClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const password = () => `${randomBytes(24).toString('base64url')}!aA1`;
const [mailbox, domain] = process.env.STAGING_RECOVERY_INBOX.split('@');
if (!mailbox || domain !== 'gmail.com') throw new Error('Usá un buzón Gmail de prueba para cuentas descartables.');
const marker = new URL('./.staging-stage1-flow.json', import.meta.url);
const ids = [];
const owner = makeClient();
const check = (name, okay, status) => {
  console.log(JSON.stringify({ test: name, result: okay ? 'ok' : 'failed', status }));
  if (!okay) throw new Error(`Falló ${name}.`);
};

try {
  const { data: login, error: loginError } = await owner.auth.signInWithPassword({
    email: process.env.STAGING_OWNER_EMAIL, password: process.env.STAGING_OWNER_PASSWORD
  });
  check('owner_login', !loginError && !!login.user, loginError?.status ?? 200);
  const { data: profile, error: profileError } = await owner.from('profiles')
    .select('company_id,role').eq('id', login.user.id).single();
  check('owner_profile', !profileError && profile?.role === 'owner', profile?.role ?? profileError?.code);
  const { data: branches, error: branchError } = await owner.from('branches')
    .select('id').eq('company_id', profile.company_id).limit(1);
  check('test_branch', !branchError && !!branches?.[0]?.id, branchError?.code);

  async function create(role) {
    const email = `${mailbox}+codex-stage2-${role}-${Date.now()}@${domain}`;
    const initial = password();
    const { data, error } = await owner.functions.invoke('create-staff-user', {
      body: { email, fullName: `Prueba descartable ${role}`, role, branchId: branches[0].id, password: initial }
    });
    check(`create_${role}`, !error && !!data?.id, error?.name);
    ids.push(data.id);
    writeFileSync(marker, JSON.stringify(ids), { mode: 0o600 });
    return { id: data.id, email, initial };
  }

  const cashier = await create('cashier');
  const adminAccount = await create('admin');
  const admin = makeClient();
  const { error: adminLoginError } = await admin.auth.signInWithPassword({
    email: adminAccount.email, password: adminAccount.initial
  });
  check('admin_login', !adminLoginError, adminLoginError?.status ?? 200);

  let assigned = password();
  const { data: resetByOwner, error: ownerResetError } = await owner.functions.invoke('reset-staff-password', {
    body: { userId: cashier.id, password: assigned }
  });
  check('owner_assigns_chosen_password', !ownerResetError && resetByOwner?.ok === true && resetByOwner?.auditLogged === true,
    ownerResetError?.name ?? resetByOwner?.error);
  const former = makeClient();
  const { error: oldPasswordError } = await former.auth.signInWithPassword({ email: cashier.email, password: cashier.initial });
  check('old_password_rejected', !!oldPasswordError, oldPasswordError?.code);
  const current = makeClient();
  const { error: currentPasswordError } = await current.auth.signInWithPassword({ email: cashier.email, password: assigned });
  check('new_password_accepted', !currentPasswordError, currentPasswordError?.code);

  const { error: cashierResetError } = await current.functions.invoke('reset-staff-password', {
    body: { userId: adminAccount.id, password: password() }
  });
  check('cashier_cannot_reset_other', cashierResetError?.context?.status === 403, cashierResetError?.context?.status);
  const { error: ownerProtectedError } = await admin.functions.invoke('reset-staff-password', {
    body: { userId: login.user.id, password: password() }
  });
  check('admin_cannot_reset_owner', ownerProtectedError?.context?.status === 403, ownerProtectedError?.context?.status);

  assigned = password();
  const { data: resetByAdmin, error: adminResetError } = await admin.functions.invoke('reset-staff-password', {
    body: { userId: cashier.id, password: assigned }
  });
  check('admin_assigns_chosen_password', !adminResetError && resetByAdmin?.ok === true && resetByAdmin?.auditLogged === true,
    adminResetError?.name ?? resetByAdmin?.error);
  await current.auth.signOut({ scope: 'local' });
  const finalLogin = makeClient();
  const { error: finalError } = await finalLogin.auth.signInWithPassword({ email: cashier.email, password: assigned });
  check('admin_new_password_accepted', !finalError, finalError?.code);
  await finalLogin.auth.signOut({ scope: 'local' });
  await admin.auth.signOut({ scope: 'local' });
} finally {
  for (const id of ids.reverse()) {
    const { data, error } = await owner.functions.invoke('delete-staff-user', { body: { id } });
    if (!error && data?.ok === true) {
      console.log(JSON.stringify({ test: 'cleanup', result: 'deleted', id }));
      continue;
    }
    // Si el admin actuó, audit_log conserva su UUID como actor y la FK impide
    // borrarlo. Se lo desactiva mediante el RPC normal, sin borrar auditoría.
    const { data: profile, error: profileError } = await owner.from('profiles')
      .select('full_name,role,branch_id,denied_permissions').eq('id', id).maybeSingle();
    if (profileError || !profile) {
      console.log(JSON.stringify({ test: 'cleanup', result: 'failed', id }));
      process.exitCode = 1;
      continue;
    }
    const { error: deactivateError } = await owner.rpc('update_staff_user', {
      p_profile_id: id, p_full_name: profile.full_name, p_role: profile.role,
      p_branch_id: profile.branch_id, p_active: false,
      p_denied_permissions: profile.denied_permissions ?? []
    });
    const { data: after } = await owner.from('profiles').select('active').eq('id', id).maybeSingle();
    const inactive = !deactivateError && after?.active === false;
    console.log(JSON.stringify({ test: 'cleanup', result: inactive ? 'inactive_audit_preserved' : 'failed', id }));
    if (!inactive) process.exitCode = 1;
  }
  if (!process.exitCode) rmSync(marker, { force: true });
  await owner.auth.signOut({ scope: 'local' });
}
