# Gestión de contraseñas: etapa 2 con Supabase Auth

## Alcance acordado

Patagonia OS sigue usando **Supabase Auth**. Se descartó el plan de migrar a otro proveedor de identidad. La etapa 1 permanece en `feature/cambio-clave`: desde Usuarios, dueño y administrador pueden asignar una clave nueva a usuarios de su empresa mediante `reset-staff-password`. Un administrador no puede cambiar la clave del titular. La función de administrador de plataforma sigue separada. No se agrega una pestaña Auditoría; el registro interno en `audit_log` se conserva.

La etapa 2 ajusta los **flujos normales de la aplicación**: los empleados no ven «Cambiar contraseña» ni un mensaje de ayuda en el menú lateral. Si abren un enlace de recuperación, `ResetPassword` verifica su perfil, les indica que pidan una clave al dueño o administrador y no les ofrece el formulario. El dueño y los administradores conservan el cambio propio y la recuperación. `Login` muestra la orientación correspondiente; no conoce el rol de un correo antes de autenticarlo, por lo que aún puede enviar un enlace a un empleado.

## Limitación aceptada

Esto **no es un bloqueo de seguridad absoluto**. Una sesión de empleado puede llamar directamente a `auth.updateUser({ password })` en la URL pública de Supabase Auth. También puede solicitar y usar un enlace de recuperación mediante la API directa. Los controles de React y la consulta de perfil de `AuthProvider` solo rigen el uso de Patagonia OS. No se debe afirmar que el empleado perdió la capacidad técnica de cambiar su clave fuera de la aplicación.

La limitación se probó en staging (`loquhcwsvsbqpinefxcc`) con una cuenta descartable: la API aceptó el cambio propio, invalidó la clave anterior y permitió el acceso con la nueva. También aceptó el enlace real de recuperación y otro cambio de clave. La cuenta se borró después. Los scripts de prueba están en `scripts/security/staging-auth-password-poc.mjs` y `scripts/security/staging-auth-recovery-poc.mjs`; no imprimen claves ni tokens.

## Despliegue y verificación en staging

La Edge Function de etapa 1 debe estar desplegada como **`reset-staff-password`** en el proyecto staging, con verificación JWT activa y los secretos normales `SUPABASE_URL`, `SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` solo del lado servidor. El frontend invoca ese nombre exacto. Su código fuente está en `supabase/functions/reset-staff-password/{handler,index}.ts`. No requiere una nueva tabla ni una migración para la etapa 2. En esta ejecución la versión con clave elegida **ya estaba desplegada en staging**: no se volvió a desplegar ni se tocó producción.

Comprobar la versión desplegada con una cuenta descartable y una clave elegida: respuesta `{ ok: true, auditLogged: true }`, clave anterior rechazada, nueva clave aceptada. Comprobar que un cajero recibe 403 y que el administrador no puede cambiar la clave del titular. `scripts/security/staging-stage1-flow.mjs` automatiza esos casos contra el proyecto staging y elimina las cuentas descartables cuando es posible. Un administrador descartable que haya actuado puede quedar referenciado por `audit_log`; en ese caso `scripts/security/staging-stage1-cleanup.mjs` lo marca inactivo y **preserva** la auditoría.

Para la etapa 2, abrir la web local configurada contra staging y comprobar:

| Rol | Menú lateral | Enlace de recuperación | Usuarios |
| --- | --- | --- | --- |
| Empleado | No muestra cambio propio ni mensaje de ayuda | Muestra la indicación, sin formulario | No puede asignar claves |
| Administrador | Ofrece cambio propio | Ofrece formulario y permite recuperar | Puede asignar clave a empleado, no al titular |
| Titular/dueño | Ofrece cambio propio | Ofrece formulario y permite recuperar | Puede asignar clave a usuarios de su empresa |

El enlace «¿Olvidaste tu contraseña?» permanece en Login para titulares y administradores. En esa pantalla anónima no se deduce el rol a partir del correo. Registrar por separado la prueba de la API directa como **limitación aceptada**, no como una prueba que deba pasar con rechazo.

## Resultados observados en staging

`staging-stage1-flow.mjs` comprobó: dueño y administrador asignaron una clave elegida a un cajero; la clave anterior fue rechazada y la nueva permitió entrar; el cajero recibió 403 al invocar la función contra otra persona; el administrador recibió 403 al apuntar al titular. Ambas respuestas exitosas confirmaron auditoría. La cuenta de cajero se borró. El administrador descartable quedó inactivo, con su fila de auditoría conservada, porque esa referencia impide borrarlo. `staging-stage1-cleanup.mjs` verificó el estado inactivo.

La web **local** (`vite --mode staging`) conectada al proyecto staging se probó con Chrome mediante `staging-stage2-ui.mjs`: cajero sin botón de cambio propio; administrador y titular con botón. Después de esa prueba se quitó el mensaje lateral del cajero y se actualizó la aserción correspondiente. Se ejercitó la pantalla de retorno de recuperación con sesiones reales de staging y `type=recovery` en el fragmento: cajero sin formulario y con indicación; administrador y titular con formulario. El administrador descartable guardó una nueva contraseña desde la pantalla y pudo ingresar con ella. Las dos cuentas de esa prueba se borraron.

La prueba de la pantalla usó un **retorno de recuperación simulado**, no un correo nuevo: Supabase aceptó dos solicitudes de email y rechazó las siguientes durante la campaña, por lo que no se forzó más el límite de envío. El enlace real de correo y la posibilidad de cambiar la clave mediante Auth se habían comprobado por separado en la prueba de concepto anterior. No se cambió la contraseña de la cuenta titular existente.

No desplegar en producción como parte de estas pruebas. Antes de publicar la web, verificar que la función de etapa 1 esté desplegada también en el proyecto de destino y que el flujo de Usuarios funcione allí; el despliegue de la web por sí solo no instala Edge Functions.
