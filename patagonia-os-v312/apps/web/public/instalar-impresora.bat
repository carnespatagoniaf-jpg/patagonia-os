@echo off
setlocal

rem Instala el "programa de impresion" de Patagonia OS en esta PC (una sola vez).
rem Baja patagonia-print-agent.ps1 de este mismo sitio, lo deja arrancando con
rem Windows y lo prende ahora. No necesita ser administrador ni instalar
rem ningun driver. Para sacarlo: borrar el acceso directo "Patagonia OS -
rem impresion" de la carpeta Inicio de Windows (shell:startup).
rem
rem Ojo al editar:
rem - Sin etiquetas ni goto: Netlify sirve este archivo con saltos de linea LF y
rem   en un .bat con LF los saltos a etiquetas pueden fallar.
rem - Los parentesis dentro de un echo de un bloque if rompen el .bat.

echo Instalando el programa de impresion de Patagonia OS...
echo.

set "DIR=%LocalAppData%\PatagoniaOS"
if not exist "%DIR%" mkdir "%DIR%"
set "AGENT=%DIR%\patagonia-print-agent.ps1"
rem Se baja a un archivo aparte y recien si es el programa de verdad se reemplaza
rem el instalado: una descarga mala no puede dejar roto el que ya andaba.
set "AGENT_NEW=%DIR%\patagonia-print-agent.ps1.descarga"

echo 1/4 Descargando el programa...
if exist "%AGENT_NEW%" del "%AGENT_NEW%"
set "URL=https://app.patagoniasystem.com.ar/patagonia-print-agent.ps1"
set "DL_OK=0"
rem Windows 7 trae PowerShell 2.0: no tiene Invoke-WebRequest y puede no
rem conectarse con TLS 1.2 - caso real Punto Carne 03/12/2026. Por eso se prueba
rem de tres formas y cada una se revisa igual: que empiece con "# Patagonia OS",
rem asi una pagina de error del sitio o del WiFi nunca pasa por el programa.
rem Forma 1: PowerShell - Invoke-WebRequest si existe, si no WebClient.
powershell -NoProfile -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }; try { if (Get-Command Invoke-WebRequest -ErrorAction SilentlyContinue) { Invoke-WebRequest -Uri $env:URL -OutFile $env:AGENT_NEW -UseBasicParsing } else { (New-Object Net.WebClient).DownloadFile($env:URL, $env:AGENT_NEW) } } catch { exit 1 }" >nul 2>nul
if exist "%AGENT_NEW%" findstr /b /c:"# Patagonia OS" "%AGENT_NEW%" >nul && set "DL_OK=1"
if "%DL_OK%"=="0" if exist "%AGENT_NEW%" del "%AGENT_NEW%"
rem Forma 2: la conexion de Internet Explorer - Msxml2.XMLHTTP. En Windows 7 con
rem IE11 esa si habla TLS 1.2 aunque PowerShell no. No se usa certutil: los
rem antivirus lo bloquean por ser un truco conocido de virus.
if "%DL_OK%"=="0" powershell -NoProfile -Command "try { $x = New-Object -ComObject Msxml2.XMLHTTP; $x.open('GET', $env:URL + '?v=' + [DateTime]::Now.Ticks, $false); $x.send(); if ($x.status -ne 200) { exit 1 }; $s = New-Object -ComObject ADODB.Stream; $s.Type = 1; $s.Open(); $s.Write($x.responseBody); $s.SaveToFile($env:AGENT_NEW, 2); $s.Close() } catch { exit 1 }" >nul 2>nul
if "%DL_OK%"=="0" if exist "%AGENT_NEW%" findstr /b /c:"# Patagonia OS" "%AGENT_NEW%" >nul && set "DL_OK=1"
if "%DL_OK%"=="0" if exist "%AGENT_NEW%" del "%AGENT_NEW%"
rem Forma 3: el programa ya bajado con Chrome desde el sistema - boton "Bajar el
rem programa a mano" - en Descargas o al lado de este archivo. El mas nuevo.
set "LOCAL_SRC="
if "%DL_OK%"=="0" for /f "delims=" %%F in ('dir /b /a-d /o-d "%USERPROFILE%\Downloads\patagonia-print-agent*.txt" 2^>nul') do if not defined LOCAL_SRC set "LOCAL_SRC=%USERPROFILE%\Downloads\%%F"
if "%DL_OK%"=="0" for /f "delims=" %%F in ('dir /b /a-d /o-d "%~dp0patagonia-print-agent*.txt" 2^>nul') do if not defined LOCAL_SRC set "LOCAL_SRC=%~dp0%%F"
if "%DL_OK%"=="0" for /f "delims=" %%F in ('dir /b /a-d /o-d "%USERPROFILE%\Downloads\patagonia-print-agent*.ps1" 2^>nul') do if not defined LOCAL_SRC set "LOCAL_SRC=%USERPROFILE%\Downloads\%%F"
if "%DL_OK%"=="0" if defined LOCAL_SRC copy /y "%LOCAL_SRC%" "%AGENT_NEW%" >nul
if "%DL_OK%"=="0" if exist "%AGENT_NEW%" findstr /b /c:"# Patagonia OS" "%AGENT_NEW%" >nul && set "DL_OK=1"
if "%DL_OK%"=="1" if defined LOCAL_SRC echo    Usando el programa bajado con Chrome.
if "%DL_OK%"=="0" (
    if exist "%AGENT_NEW%" del "%AGENT_NEW%"
    echo.
    echo No se pudo descargar el programa desde esta ventana.
    echo Hacelo asi: en el sistema, Mostrador - engranaje - "Impresora de
    echo tickets" - tocar "Bajar el programa a mano". Cuando termine de bajar,
    echo volve a abrir este archivo instalar-impresora. Si sigue igual,
    echo contactanos.
    echo.
    pause
    exit /b 1
)

echo 2/4 Frenando la version anterior, si habia...
powershell -NoProfile -Command "Get-WmiObject Win32_Process | Where-Object { $_.CommandLine -like '*patagonia-print-agent*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
move /y "%AGENT_NEW%" "%AGENT%" >nul
if errorlevel 1 (
    echo.
    echo No se pudo guardar el programa en la carpeta PatagoniaOS. Contactanos.
    echo.
    pause
    exit /b 1
)

echo 3/4 Dejandolo para que arranque solo con Windows...
rem Algunos antivirus no dejan que PowerShell cree el acceso directo en la
rem carpeta Inicio y la PC responde "Acceso denegado" - caso real 01/12/2026.
rem Entonces se prueba con el registro del usuario - reg.exe, sin PowerShell -
rem y si tampoco se puede, se sigue igual: el programa se prende ahora y hoy
rem imprime; solo hay que volver a abrir este archivo despues de reiniciar.
set "AUTOSTART_OK=1"
powershell -NoProfile -Command "$q = [char]34; $s = (New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup') + '\Patagonia OS - impresion.lnk'); $s.TargetPath = 'powershell.exe'; $s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ' + $q + $env:AGENT + $q; $s.WindowStyle = 7; $s.Description = 'Patagonia OS - programa de impresion de tickets'; $s.Save()" 2>nul
if errorlevel 1 set "AUTOSTART_OK=0"
if "%AUTOSTART_OK%"=="0" reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "PatagoniaOSImpresion" /t REG_SZ /d "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"%AGENT%\"" /f >nul 2>nul
if "%AUTOSTART_OK%"=="0" if not errorlevel 1 set "AUTOSTART_OK=1"
if "%AUTOSTART_OK%"=="0" (
    echo.
    echo AVISO: el antivirus de esta PC no dejo que el programa arranque solo
    echo con Windows. Igual lo prendemos ahora y va a imprimir.
    echo Cada vez que prendas la PC, abri de nuevo este archivo
    echo instalar-impresora antes de usar el sistema.
    echo.
)

echo 4/4 Prendiendolo ahora...
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%AGENT%"

rem Al arrancar el programa se prepara unos segundos (mas en una PC lenta):
rem se reintenta hasta 30 segundos antes de decir que no contesta.
rem WebClient y no Invoke-RestMethod: este ultimo no existe en Windows 7.
powershell -NoProfile -Command "for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Seconds 3; try { $s = (New-Object Net.WebClient).DownloadString('http://127.0.0.1:9101/ping'); if ($s -match 'ok.:true') { exit 0 } } catch { } }; exit 1"
if errorlevel 1 (
    echo.
    echo El programa se instalo pero no contesta. Cerra esta ventana, espera
    echo unos segundos y proba de nuevo desde el sistema. Si sigue igual,
    echo contactanos.
    echo.
    pause
    exit /b 1
)

echo.
echo ============================================================
if "%AUTOSTART_OK%"=="1" echo LISTO. El programa de impresion ya esta funcionando y va a
if "%AUTOSTART_OK%"=="1" echo arrancar solo cada vez que prendas la PC.
if "%AUTOSTART_OK%"=="0" echo LISTO. El programa de impresion ya esta funcionando.
if "%AUTOSTART_OK%"=="0" echo Ojo: al reiniciar la PC hay que abrir de nuevo este archivo.
echo.
echo Ahora volve al sistema en Chrome:
echo   Mostrador - engranaje arriba a la derecha - "Impresora de
echo   tickets" - tocar "Ya lo instale, volver a buscar" - elegir tu
echo   impresora - "Imprimir ticket de prueba".
echo.
echo Si Chrome pregunta si permitis acceder a dispositivos de tu red
echo local, toca PERMITIR: es este programa, que esta en tu misma PC.
echo ============================================================
echo.
pause
