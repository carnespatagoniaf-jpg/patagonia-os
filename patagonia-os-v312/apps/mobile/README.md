# App de Patagonia OS (Android y iPhone)

Es una app de Capacitor que abre el sistema publicado (https://app.patagoniasystem.com.ar). Lo que se publica en
la web aparece solo en la app: solo hay que subir una versión nueva a las tiendas si cambia algo de acá (ícono,
nombre, permisos, plugins).

- Configuración: `capacitor.config.json` (id `ar.com.patagoniasystem.app`).
- Sin internet muestra `www/sin-conexion.html`.
- Ícono y pantalla de inicio: `assets/` y `npm run assets`.

## Android
Necesita Java 21 (`JAVA_HOME`) y el SDK de Android (`ANDROID_HOME`).

- Prueba: `npm run android:debug` → `android/app/build/outputs/apk/debug/app-debug.apk`
- Para Google Play: `npm run android:release` → `android/app/build/outputs/bundle/release/app-release.aab`

La firma lee `keystore.properties` (no va al repo). La clave original está guardada fuera del repositorio, en
"Documents/Patagonia - claves app". Si se pierde, Google Play permite pedir una clave de subida nueva.

Antes de cada subida a Play, aumentar `versionCode` (y `versionName`) en `android/app/build.gradle`.

## iPhone
El proyecto está en `ios/`. Se compila en una Mac (o en una Mac en la nube de GitHub Actions) con Xcode.
