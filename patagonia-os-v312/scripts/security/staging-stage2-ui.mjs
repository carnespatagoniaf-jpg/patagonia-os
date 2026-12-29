// Prueba de la web local contra Supabase staging. Crea cuentas descartables,
// comprueba el menú y la pantalla de retorno de recuperación de cada rol.
// Usa sesiones de staging con type=recovery para probar la UI sin consumir
// envíos de correo. No imprime claves ni tokens.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';

const envFile = readFileSync(new URL('../../apps/web/.env', import.meta.url), 'utf8');
const readEnv = (key) => envFile.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const url = readEnv('VITE_SUPABASE_URL');
const key = readEnv('VITE_SUPABASE_ANON_KEY');
if (new URL(url).hostname !== 'loquhcwsvsbqpinefxcc.supabase.co' || !key) throw new Error('Solo staging.');
if (process.env.ALLOW_STAGING_DISPOSABLE_ACCOUNT !== 'yes' || !process.env.STAGING_OWNER_EMAIL ||
    !process.env.STAGING_OWNER_PASSWORD || !process.env.STAGING_RECOVERY_INBOX) throw new Error('Faltan variables de prueba.');
const base = 'http://127.0.0.1:5173';
const [mailbox, domain] = process.env.STAGING_RECOVERY_INBOX.split('@');
if (!mailbox || domain !== 'gmail.com') throw new Error('Usá un Gmail de prueba.');
const makeClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const owner = makeClient();
const marker = new URL('./.staging-stage2-ui.json', import.meta.url);
const accounts = [];
let browser;
const check = (name, condition) => {
  console.log(JSON.stringify({ test: name, result: condition ? 'ok' : 'failed' }));
  if (!condition) throw new Error(`Falló ${name}.`);
};

try {
  const { data: login, error: loginError } = await owner.auth.signInWithPassword({
    email: process.env.STAGING_OWNER_EMAIL, password: process.env.STAGING_OWNER_PASSWORD
  });
  check('owner_login', !loginError && !!login.user);
  const { data: profile, error: profileError } = await owner.from('profiles')
    .select('company_id,role').eq('id', login.user.id).single();
  check('owner_role', !profileError && profile?.role === 'owner');
  const { data: branches, error: branchError } = await owner.from('branches')
    .select('id').eq('company_id', profile.company_id).limit(1);
  check('test_branch', !branchError && !!branches?.[0]?.id);

  async function create(role) {
    const email = `${mailbox}+codex-stage2-ui-${role}-${Date.now()}@${domain}`;
    const initial = `${randomBytes(24).toString('base64url')}!aA1`;
    const { data, error } = await owner.functions.invoke('create-staff-user', {
      body: { email, fullName: `Prueba interfaz ${role}`, role, branchId: branches[0].id, password: initial }
    });
    check(`create_${role}`, !error && !!data?.id);
    const account = { id: data.id, email, role, initial };
    accounts.push(account);
    writeFileSync(marker, JSON.stringify(accounts.map(({ initial: _initial, ...rest }) => rest)), { mode: 0o600 });
    return account;
  }

  const cashier = await create('cashier');
  const admin = await create('admin');
  browser = await chromium.launch({ channel: 'chrome' });

  async function checkMenu(role, email, password, expectedButton) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.locator('input[type="email"]').waitFor({ timeout: 120000 });
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.getByRole('button', { name: 'Salir' }).waitFor({ timeout: 20000 });
    const hasButton = await page.getByRole('button', { name: 'Cambiar contraseña' }).count() > 0;
    check(`${role}_password_button`, hasButton === expectedButton);
    if (!expectedButton) {
      const help = await page.getByText('Pedile una contraseña nueva al dueño o a un administrador de tu empresa.').count();
      check(`${role}_no_sidebar_help`, help === 0);
    }
    await context.close();
  }
  await checkMenu('cashier', cashier.email, cashier.initial, false);
  await checkMenu('admin', admin.email, admin.initial, true);
  await checkMenu('owner', process.env.STAGING_OWNER_EMAIL, process.env.STAGING_OWNER_PASSWORD, true);

  async function checkRecovery(role, email, password, expectedForm) {
    const client = makeClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    check(`${role}_recovery_session`, !error && !!data.session);
    const fragment = new URLSearchParams({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_in: '3600', token_type: 'bearer', type: 'recovery'
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${base}/#${fragment}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.getByRole('heading', { name: expectedForm ? 'Elegí una contraseña nueva' : 'Pedí una contraseña nueva' })
      .waitFor({ timeout: 30000 });
    if (expectedForm) await page.getByRole('button', { name: 'Guardar contraseña' }).waitFor({ timeout: 30000 });
    const hasForm = await page.getByRole('button', { name: 'Guardar contraseña' }).count() > 0;
    check(`${role}_recovery_form`, hasForm === expectedForm);
    if (!expectedForm) {
      check(`${role}_recovery_help`, await page.getByText('Pedile una contraseña nueva al dueño o a un administrador de tu empresa.').count() > 0);
    }
    if (role === 'admin') {
      const replacement = `${randomBytes(24).toString('base64url')}!aA1`;
      const fields = page.locator('form input[type="password"]');
      await fields.nth(0).fill(replacement);
      await fields.nth(1).fill(replacement);
      await page.getByRole('button', { name: 'Guardar contraseña' }).click();
      await page.getByRole('button', { name: 'Salir' }).waitFor({ timeout: 30000 });
      const verify = makeClient();
      const { error: verifyError } = await verify.auth.signInWithPassword({ email, password: replacement });
      check('admin_recovery_new_password_login', !verifyError);
      await verify.auth.signOut({ scope: 'local' });
    }
    await context.close();
    await client.auth.signOut({ scope: 'local' });
  }
  await checkRecovery('cashier', cashier.email, cashier.initial, false);
  await checkRecovery('admin', admin.email, admin.initial, true);
  await checkRecovery('owner', process.env.STAGING_OWNER_EMAIL, process.env.STAGING_OWNER_PASSWORD, true);
} finally {
  if (browser) await browser.close();
  for (const account of accounts.reverse()) {
    const { data, error } = await owner.functions.invoke('delete-staff-user', { body: { id: account.id } });
    console.log(JSON.stringify({ test: 'cleanup', result: !error && data?.ok === true ? 'deleted' : 'failed', id: account.id }));
    if (error || data?.ok !== true) process.exitCode = 1;
  }
  if (!process.exitCode) rmSync(marker, { force: true });
  await owner.auth.signOut({ scope: 'local' });
}
