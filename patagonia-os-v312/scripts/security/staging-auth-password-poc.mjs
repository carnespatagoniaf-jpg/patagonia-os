// Prueba deliberada y acotada a staging. No imprime credenciales ni tokens.
// Cambia la clave de una cuenta descartable para probar la API directa.
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const expectedProject = 'loquhcwsvsbqpinefxcc';
const source = readFileSync(new URL('../../apps/web/.env', import.meta.url), 'utf8');
const env = Object.fromEntries(source.split(/\r?\n/).filter((line) => /^[A-Z_]+=/.test(line)).map((line) => {
  const index = line.indexOf('=');
  return [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, '')];
}));
const url = env.VITE_SUPABASE_URL;
const key = env.VITE_SUPABASE_ANON_KEY;

if (new URL(url).hostname !== `${expectedProject}.supabase.co`) {
  throw new Error('Esta prueba solo puede apuntar al proyecto de staging esperado.');
}
if (!key || !process.env.STAGING_OWNER_EMAIL || !process.env.STAGING_OWNER_PASSWORD || !process.env.STAGING_RECOVERY_INBOX) {
  throw new Error('Faltan las variables de la cuenta dueña de staging.');
}

if (process.env.ALLOW_STAGING_DISPOSABLE_ACCOUNT !== 'yes') {
  throw new Error('Definí ALLOW_STAGING_DISPOSABLE_ACCOUNT=yes para crear la cuenta descartable.');
}

const makeClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const owner = makeClient();
const { data: ownerLogin, error: ownerError } = await owner.auth.signInWithPassword({
  email: process.env.STAGING_OWNER_EMAIL,
  password: process.env.STAGING_OWNER_PASSWORD
});
if (ownerError || !ownerLogin.user) throw new Error(`No se pudo entrar como dueño en staging (${ownerError?.code ?? ownerError?.status ?? 'sin usuario'}).`);
const { data: ownerProfile, error: profileError } = await owner.from('profiles').select('company_id').eq('id', ownerLogin.user.id).single();
if (profileError || !ownerProfile?.company_id) throw new Error('No se pudo leer la empresa de pruebas.');
const { data: branches, error: branchError } = await owner.from('branches').select('id').eq('company_id', ownerProfile.company_id).limit(1);
if (branchError || !branches?.[0]?.id) throw new Error('No hay una sucursal visible para la prueba.');

const [mailbox, domain] = process.env.STAGING_RECOVERY_INBOX.split('@');
if (!mailbox || !domain || !/^[a-z0-9.-]+$/i.test(domain)) throw new Error('Buzón de prueba inválido.');
const email = `${mailbox}+codex-stage2-${Date.now()}@${domain}`;
const firstPassword = `${randomBytes(24).toString('base64url')}!aA1`;
const secondPassword = `${randomBytes(24).toString('base64url')}!aA1`;
const { data: created, error: createError } = await owner.functions.invoke('create-staff-user', {
  body: { email, fullName: 'Prueba descartable etapa 2', role: 'cashier', branchId: branches[0].id, password: firstPassword }
});
if (createError || !created?.id) throw new Error(`No se pudo crear el cajero descartable (${createError?.name ?? 'respuesta inválida'}).`);
writeFileSync(new URL('./.staging-auth-poc.json', import.meta.url), JSON.stringify({ id: created.id, email }), { mode: 0o600 });
console.log(JSON.stringify({ test: 'create_disposable_cashier', result: 'accepted', email }));

const cashier = makeClient();
const { error: signInError } = await cashier.auth.signInWithPassword({ email, password: firstPassword });
console.log(JSON.stringify({ test: 'disposable_cashier_sign_in', result: signInError ? 'rejected' : 'accepted', code: signInError?.code ?? null }));
if (signInError) process.exitCode = 1;
else {
  const { error: changeError } = await cashier.auth.updateUser({ password: secondPassword });
  console.log(JSON.stringify({ test: 'direct_auth_updateUser_new_password', result: changeError ? 'rejected' : 'accepted', code: changeError?.code ?? null, status: changeError?.status ?? 200 }));
  if (changeError) process.exitCode = 1;
  await cashier.auth.signOut({ scope: 'local' });

  if (!changeError) {
    const oldLogin = makeClient();
    const { error: oldError } = await oldLogin.auth.signInWithPassword({ email, password: firstPassword });
    console.log(JSON.stringify({ test: 'old_password_after_self_change', result: oldError ? 'rejected' : 'accepted', code: oldError?.code ?? null }));
    if (!oldError) { process.exitCode = 1; await oldLogin.auth.signOut({ scope: 'local' }); }
    const newLogin = makeClient();
    const { error: newError } = await newLogin.auth.signInWithPassword({ email, password: secondPassword });
    console.log(JSON.stringify({ test: 'new_password_after_self_change', result: newError ? 'rejected' : 'accepted', code: newError?.code ?? null }));
    if (newError) process.exitCode = 1;
    else await newLogin.auth.signOut({ scope: 'local' });
  }
}

const anonymous = makeClient();
const { error: recoveryError } = await anonymous.auth.resetPasswordForEmail(email);
console.log(JSON.stringify({ test: 'direct_auth_recovery_request', result: recoveryError ? 'rejected' : 'accepted', code: recoveryError?.code ?? null, status: recoveryError?.status ?? 200 }));
if (recoveryError) process.exitCode = 1;
await owner.auth.signOut({ scope: 'local' });
