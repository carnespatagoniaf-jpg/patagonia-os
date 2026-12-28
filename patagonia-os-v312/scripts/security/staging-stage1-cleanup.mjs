// Limpia cuentas de staging creadas por staging-stage1-flow.mjs.
// Un admin que actuó queda referenciado por audit_log: se desactiva sin borrar historial.
import { readFileSync, rmSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const marker = new URL('./.staging-stage1-flow.json', import.meta.url);
const ids = JSON.parse(readFileSync(marker, 'utf8'));
const envFile = readFileSync(new URL('../../apps/web/.env', import.meta.url), 'utf8');
const readEnv = (key) => envFile.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const url = readEnv('VITE_SUPABASE_URL');
const key = readEnv('VITE_SUPABASE_ANON_KEY');
if (new URL(url).hostname !== 'loquhcwsvsbqpinefxcc.supabase.co' || !key) throw new Error('Solo staging.');
if (!process.env.STAGING_OWNER_EMAIL || !process.env.STAGING_OWNER_PASSWORD) throw new Error('Faltan credenciales de prueba.');
const owner = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const { error: loginError } = await owner.auth.signInWithPassword({
  email: process.env.STAGING_OWNER_EMAIL, password: process.env.STAGING_OWNER_PASSWORD
});
if (loginError) throw new Error('No se pudo iniciar sesión en staging.');

let cleaned = true;
for (const id of ids) {
  const { data: profile, error: profileError } = await owner.from('profiles')
    .select('id,full_name,role,branch_id,active,denied_permissions').eq('id', id).maybeSingle();
  if (profileError) throw profileError;
  if (!profile) continue;
  const { data, error } = await owner.functions.invoke('delete-staff-user', { body: { id } });
  if (!error && data?.ok === true) {
    console.log(JSON.stringify({ test: 'cleanup', result: 'deleted', id }));
    continue;
  }
  const { error: deactivateError } = await owner.rpc('update_staff_user', {
    p_profile_id: id, p_full_name: profile.full_name, p_role: profile.role,
    p_branch_id: profile.branch_id, p_active: false,
    p_denied_permissions: profile.denied_permissions ?? []
  });
  const { data: after, error: verifyError } = await owner.from('profiles')
    .select('active').eq('id', id).maybeSingle();
  const inactive = !deactivateError && !verifyError && after?.active === false;
  console.log(JSON.stringify({ test: 'cleanup', result: inactive ? 'inactive_audit_preserved' : 'failed', id }));
  if (!inactive) cleaned = false;
}
await owner.auth.signOut({ scope: 'local' });
if (cleaned) rmSync(marker);
else process.exitCode = 1;
