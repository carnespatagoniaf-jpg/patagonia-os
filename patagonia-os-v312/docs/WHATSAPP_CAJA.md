# WhatsApp en la caja (migraciones 217 y 218)

> **Desde la 218 hay dos formas de conectar un local.** La que se usa (decisión del dueño, 29/11/2026, "más sencillo
> para la gente") es **por QR, como WhatsApp Web**: Ventas → WhatsApp → "Conectar WhatsApp", se escanea desde el
> celular y listo. Necesita el puente prendido (`tools/whatsapp-puente`, ver su LEEME). WhatsApp no lo permite
> oficialmente y puede bloquear el número. La API oficial de Meta (abajo) queda disponible para quien la quiera.

Los mensajes que le mandan al WhatsApp de un local aparecen en Ventas → WhatsApp. La cajera contesta desde ahí y puede mandar la lista de precios. Usa la API oficial de WhatsApp Cloud de Meta, la misma del resumen diario (migración 209).

## Qué hay que hacer una sola vez (Patagonia)

1. **Número.** El local necesita un número que pueda pasar a la API.
   - Puede ser uno nuevo (chip nuevo, sin WhatsApp instalado).
   - O el número que el local ya usa en **WhatsApp Business** del celular, con la opción "coexistencia" de Meta: el número sigue andando en el celular y además entra al sistema. En ese caso, al conectarlo, Meta pide escanear un QR desde la app WhatsApp Business del celular.
   - Un número de WhatsApp común (no Business) no se puede usar sin pasarlo antes a WhatsApp Business.
2. **Meta.** En business.facebook.com, en la misma cuenta y app de Meta del resumen diario: WhatsApp → Configuración de la API → "Agregar número de teléfono". Verificar el número con el código por SMS o llamada. Anotar el **Phone number ID** (son solo números; no es el teléfono).
3. **Token.** El usuario del sistema que generó `WHATSAPP_TOKEN` tiene que tener asignada la cuenta de WhatsApp (WABA) de ese número, con permisos `whatsapp_business_messaging` y `whatsapp_business_management`. Si es la misma WABA del resumen diario, ya está.
4. **Webhook** (una sola vez para todos los locales). En la app de Meta → WhatsApp → Configuración → Webhook:
   - URL de devolución de llamada: `https://<proyecto>.supabase.co/functions/v1/whatsapp`
   - Token de verificación: el mismo texto que el secreto `WHATSAPP_VERIFY_TOKEN`.
   - Suscribirse al campo **messages**.
5. **Secretos** de las Edge Functions (Supabase → Edge Functions → Secrets), en producción y en staging:
   - `WHATSAPP_TOKEN` (ya existe por el resumen diario)
   - `WHATSAPP_APP_SECRET` = "Clave secreta de la app" (app de Meta → Configuración → Básica). Sin esto la función no acepta nada de Meta.
   - `WHATSAPP_VERIFY_TOKEN` = un texto largo inventado, el mismo del paso 4.
6. **Conectar el número a la empresa** (como administrador de plataforma, en el SQL Editor o con la sesión del panel):
   ```sql
   select public.whatsapp_set_number('<company_id>', '<phone_number_id>', '+54 9 11 xxxx-xxxx', '<branch_id o null>', true);
   ```
   `branch_id` null = lo ven todos los locales de la empresa; con un local, solo ese local (y el dueño/administrador).
7. **Prender la pantalla:** panel de plataforma → la empresa → "Pantallas a pedido" → WhatsApp.

## Cómo funciona

- Meta llama a la Edge Function `whatsapp` (sin sesión, `--no-verify-jwt`, con la firma `X-Hub-Signature-256` revisada con `WHATSAPP_APP_SECRET`). Cada mensaje entra por `whatsapp_receive` y cada estado (enviado/entregado/leído/falló) por `whatsapp_status`. Un número que no está en `whatsapp_numbers` se ignora.
- Para mandar, la web llama a la misma función con la sesión. `whatsapp_prepare_send` (con esa sesión) revisa empresa, pantalla, rol y local, y si sigue abierta la ventana de 24 h. Se manda por la Graph API y se anota con `whatsapp_record_sent` (queda en `audit_log` como `whatsapp.send`).
- La web no usa Realtime: la pantalla consulta los chats y el chat abierto cada 2 s (sin apilar consultas si internet anda lenta); el número del menú, cada 5 s.
- Quién lo ve: dueño, administrador, encargado y caja (`whatsapp.use`). El contador no.
- Fotos, audios, videos y archivos: la función los baja de Meta después de contestarle (EdgeRuntime.waitUntil), hasta 16 MB, al bucket privado `whatsapp-media` (`<empresa>/<chat>/<mensaje>.<ext>`) y los anota con `whatsapp_set_media`. La web los muestra con un link firmado de 1 hora; la política del bucket solo deja leer archivos de mensajes que la persona ve.
- Contactos (`whatsapp_contacts`, uno por teléfono y empresa): nombre de WhatsApp, nombre que le pone el local, notas, cliente de Clientes (al primer mensaje se vincula solo si un único cliente activo tiene los mismos últimos 10 números), primer y último mensaje, cantidad. Se edita con `whatsapp_save_contact`; se baja en CSV o .vcf para el celular.

## Límites (a propósito, para la primera versión)

- **Regla de 24 h de Meta:** solo se puede escribir dentro de las 24 h siguientes al último mensaje del cliente. Pasado eso, la pantalla no deja escribir. Para escribir primero (por ejemplo mandar la lista a todos los clientes) hacen falta plantillas aprobadas por Meta, que se pagan por mensaje. No está hecho.
- Solo se mandan mensajes de texto (la lista de precios va como texto; si pasa de 4000 letras se parte en varios).

## Costos

Recibir y contestar dentro de las 24 h es gratis en la API de WhatsApp. Las plantillas (si algún día se usan) se cobran por mensaje.
