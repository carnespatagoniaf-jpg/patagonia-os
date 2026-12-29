// Eliminación de la cuenta descartable si no se pudo completar la prueba de correo.
// No imprime contraseñas ni tokens. Solo admite el proyecto de staging esperado.
import { readFileSync, rmSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const markerUrl = new URL('./.staging-auth-poc.json', import.meta.url);
const { id } = JSON.parse(readFileSync(markerUrl, 'utf8'));
const envFile = readFileSync(new URL('../../apps/web/.env', import.meta.url), 'utf8');
const readEnv = (key) => envFile.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const url = readEnv('VITE_SUPABASE_URL');
const key = readEnv('VITE_SUPABASE_ANON_KEY');
if (new URL(url).hostname !== 'loquhcwsvsbqpinefxcc.supabase.co' || !key) throw new Error('Proyecto equivocado.');
if (!process.env.STAGING_OWNER_EMAIL || !process.env.STAGING_OWNER_PASSWORD) throw new Error('Faltan credenciales de prueba.');
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error('Marcador inválido.');

const owner = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const { error: signInError } = await owner.auth.signInWithPassword({
  email: process.env.STAGING_OWNER_EMAIL,
  password: process.env.STAGING_OWNER_PASSWORD
});
if (signInError) throw new Error('No se pudo iniciar sesión en staging.');
const { data, error } = await owner.functions.invoke('delete-staff-user', { body: { id } });
await owner.auth.signOut({ scope: 'local' });
if (error || data?.ok !== true) throw new Error('No se pudo borrar la cuenta descartable. El marcador se conservó para reintentar.');
rmSync(markerUrl);
console.log(JSON.stringify({ test: 'cleanup_disposable_cashier', result: 'deleted', id }));
