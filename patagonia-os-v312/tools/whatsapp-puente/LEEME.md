# Puente de WhatsApp por QR (migración 218)

Programa que tiene que estar **siempre prendido** para que funcione el WhatsApp conectado por QR (como WhatsApp Web).
Mantiene abiertas las sesiones de WhatsApp de los locales y las une con la base de Patagonia OS:

- Cuando alguien toca "Conectar WhatsApp" en Ventas → WhatsApp, el puente arma el QR y lo muestra en esa pantalla.
- Los mensajes que entran (con fotos, audios y archivos) aparecen en el sistema.
- Lo que la caja contesta desde el sistema lo manda el puente. Lo que se contesta desde el celular también aparece.

Solo hace conexiones de salida (a WhatsApp y a Supabase): anda en cualquier PC o servidor con internet, sin abrir
puertos. La sesión se guarda en la base (`whatsapp_web_auth`), así que se puede apagar, reiniciar o mudar de PC sin
volver a escanear el QR. Un solo puente atiende a todos los locales y todas las empresas.

## Prender

1. Node 20 o más nuevo.
2. Copiar `.env.example` a `.env` y completar `SUPABASE_SERVICE_ROLE_KEY` (Supabase → Project Settings → API keys →
   `service_role`). **Esa clave abre toda la base: no se comparte ni se sube a GitHub** (`.env` está en `.gitignore`).
3. Doble clic en `PRENDER-WHATSAPP.bat` (instala lo que falte la primera vez y, si se cae, vuelve a arrancar solo).
   O `npm install` y `npm start`.

Si el puente está apagado más de 2 minutos, la pantalla WhatsApp avisa "El programa que mantiene la conexión no está
prendido". Los mensajes que entren mientras tanto llegan cuando se vuelve a prender (WhatsApp los guarda unos días).

## Ojo

WhatsApp no permite oficialmente este tipo de conexión y puede bloquear el número (decisión del dueño, 29/11/2026,
sabiendo el riesgo). Para bajar el riesgo: no mandar mensajes masivos ni a gente que no escribió primero.

## Pruebas

`npm test` (lógica pura de los mensajes, `src/parse.ts`) y `npm run typecheck`.
