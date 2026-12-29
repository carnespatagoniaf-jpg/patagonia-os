// Usa UNA VEZ el enlace de recuperación del cajero descartable de la prueba
// anterior, comprueba que Auth permite cambiar la clave y elimina la cuenta.
// No imprime tokens, contraseñas ni el enlace.
import { readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const project = 'loquhcwsvsbqpinefxcc';
const markerUrl = new URL('./.staging-auth-poc.json', import.meta.url);
const { id, email } = JSON.parse(readFileSync(markerUrl, 'utf8'));
const envFile = readFileSync(new URL('../../apps/web/.env', import.meta.url), 'utf8');
const readEnv = (key) => envFile.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const url = readEnv('VITE_SUPABASE_URL');
const key = readEnv('VITE_SUPABASE_ANON_KEY');
if (new URL(url).hostname !== `${project}.supabase.co`) throw new Error('Proyecto equivocado.');
if (!key || !process.env.STAGING_RECOVERY_URL || !process.env.STAGING_OWNER_EMAIL || !process.env.STAGING_OWNER_PASSWORD) throw new Error('Faltan datos de prueba.');
const link = new URL(process.env.STAGING_RECOVERY_URL);
if (link.hostname !== `${project}.supabase.co` || link.pathname !== '/auth/v1/verify' || link.searchParams.get('type') !== 'recovery') {
  throw new Error('El enlace no corresponde a la recuperación de staging.');
}

const makeClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
try {
  const verified = await fetch(link, { redirect: 'manual' });
  const redirect = verified.headers.get('location');
  const target = redirect ? new URL(redirect, link) : null;
  const fragment = new URLSearchParams(target?.hash.replace(/^#/, '') ?? '');
  console.log(JSON.stringify({ test: 'recovery_link_verification', status: verified.status, hasSession: Boolean(fragment.get('access_token') && fragment.get('refresh_token')) }));
  if (!fragment.get('access_token') || !fragment.get('refresh_token')) throw new Error('Auth no devolvió una sesión de recuperación.');

  const cashier = makeClient();
  const { error: sessionError } = await cashier.auth.setSession({ access_token: fragment.get('access_token'), refresh_token: fragment.get('refresh_token') });
  if (sessionError) throw new Error(`No se pudo establecer la sesión de recuperación (${sessionError.code ?? sessionError.status}).`);
  const replacement = `${randomBytes(24).toString('base64url')}!aA1`;
  const { error: changeError } = await cashier.auth.updateUser({ password: replacement });
  console.log(JSON.stringify({ test: 'employee_recovery_password_change', result: changeError ? 'rejected' : 'accepted', code: changeError?.code ?? null, status: changeError?.status ?? 200 }));
  if (changeError) throw new Error('No se completó el cambio mediante el enlace.');
  await cashier.auth.signOut({ scope: 'local' });

  const newLogin = makeClient();
  const { error: newError } = await newLogin.auth.signInWithPassword({ email, password: replacement });
  console.log(JSON.stringify({ test: 'login_after_recovery', result: newError ? 'rejected' : 'accepted', code: newError?.code ?? null }));
  if (!newError) await newLogin.auth.signOut({ scope: 'local' });
  else process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ test: 'recovery_flow', result: 'failed', reason: error instanceof Error ? error.message : 'error' }));
  process.exitCode = 1;
} finally {
  const owner = makeClient();
  const { error: ownerError } = await owner.auth.signInWithPassword({ email: process.env.STAGING_OWNER_EMAIL, password: process.env.STAGING_OWNER_PASSWORD });
  if (ownerError) {
    console.log(JSON.stringify({ test: 'cleanup_disposable_cashier', result: 'failed', reason: 'owner_sign_in', id }));
    process.exitCode = 1;
  } else {
    const { data, error } = await owner.functions.invoke('delete-staff-user', { body: { id } });
    const deleted = !error && data?.ok === true;
    console.log(JSON.stringify({ test: 'cleanup_disposable_cashier', result: deleted ? 'deleted' : 'failed', id, code: error?.name ?? null }));
    if (deleted) rmSync(markerUrl);
    else process.exitCode = 1;
    await owner.auth.signOut({ scope: 'local' });
  }
}
