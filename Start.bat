@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "FCC_DIR=%~dp0"
if "%FCC_DIR:~-1%"=="\" set "FCC_DIR=%FCC_DIR:~0,-1%"
set "FCC_ROOT_DIR=%FCC_DIR%"

set "CLI_MODE=0"
set "SUBCMD=%~1"
if defined SUBCMD set "CLI_MODE=1"

if /I "%SUBCMD%"=="--help" goto show_help
if /I "%SUBCMD%"=="-h" goto show_help
if /I "%SUBCMD%"=="help" goto show_help
if "%SUBCMD%"=="/?" goto show_help

if not exist "%FCC_DIR%\package.json" (
    echo ERROR: package.json not found at %FCC_DIR%
    if "%CLI_MODE%"=="0" pause
    exit /b 1
)

cd /d "%FCC_DIR%"

if exist "%FCC_DIR%\scripts\check-node.bat" goto run_check_node
if exist "%FCC_DIR%\runtime\node.exe" (
    set "NODE_EXE=%FCC_DIR%\runtime\node.exe"
    goto after_check_node
)
where node >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js 24 not found. Install via: winget install OpenJS.NodeJS.24
    if "%CLI_MODE%"=="0" pause
    exit /b 1
)
set "NODE_EXE=node"
goto after_check_node

:run_check_node
call "%FCC_DIR%\scripts\check-node.bat"
if errorlevel 1 (
    if "%CLI_MODE%"=="0" pause
    exit /b 1
)

:after_check_node

call "%FCC_DIR%\scripts\load-bind-port.bat"
call :detect_release
call :ensure_deps

if "%CLI_MODE%"=="1" goto dispatch_cli

:menu
set "UPDATE_MSG="
for /f "usebackq delims=" %%A in (`"%NODE_EXE%" "%FCC_DIR%\scripts\check-update.mjs" 2^>nul`) do set "UPDATE_MSG= %%A"
cls
echo.
echo  Factorio Control Center!UPDATE_MSG!
echo.
echo  1. Start panel
echo  2. Stop panel
echo  3. Install service        
echo  4. Remove service
echo  5. Start service
echo  6. Stop service
echo  7. Update panel
echo  8. Show panel log
echo  9. Status
echo 10. HTTPS / Domain ^(Caddy^)
echo 11. Backup / Restore ^(CLI^)
echo 12. Exit
echo.
set /p "ACTION=Choose [1-12]: "

if "%ACTION%"=="1" goto start_panel
if "%ACTION%"=="2" goto stop_panel
if "%ACTION%"=="3" goto install_service
if "%ACTION%"=="4" goto remove_service
if "%ACTION%"=="5" goto start_service
if "%ACTION%"=="6" goto stop_service
if "%ACTION%"=="7" goto update_panel
if "%ACTION%"=="8" goto show_logs
if "%ACTION%"=="9" goto panel_status
if "%ACTION%"=="10" goto manage_caddy
if "%ACTION%"=="11" goto manage_backups
if "%ACTION%"=="12" exit /b 0
goto menu

:show_help
echo.
echo Factorio Control Center - Windows Launcher ^& CLI
echo.
echo Usage:
echo   Start.bat                           Open interactive menu
echo   Start.bat ^<command^> [options]       Run non-interactively ^(no pause^)
echo.
echo Commands:
echo   start [--foreground] [--quiet]      Start panel process
echo   stop                                Stop running panel / service
echo   status                              Show panel and service status
echo   logs                                Show panel log
echo   install-service [options]           Install Windows service ^(NSSM^)
echo       --host ^<ip^> --port ^<port^> --public-url ^<url^>
echo       --public-host ^<h^> --public-port ^<p^> --data-dir ^<dir^>
echo       --no-caddy --no-start --quiet
echo   remove-service [--quiet]            Remove Windows service
echo   start-service [--quiet]             Start Windows service
echo   stop-service [--quiet]              Stop Windows service
echo   service-status                      Query Windows service status
echo   update [options]                    Update panel
echo       --yes --quiet --archive ^<zip^> --no-start
echo   caddy ^<action^> [options]            Manage Caddy HTTPS ^& external proxy
echo       setup ^<domain^> [--yes] [--force] [--quiet] [--no-http3]
echo       external-proxy ^<domain^|url^> [--port ^<p^>] [--proxy all^|caddy^|nginx^|traefik] [--yes] [--quiet]
echo       disable [--yes] [--force] [--quiet]
echo       status ^| current-domain ^| menu
echo   backup [args...]                    Backup / restore CLI
echo   help, --help, -h                    Show this help message
echo.
exit /b 0

:dispatch_cli
shift
set "REST_ARGS="
:collect_rest
if "%~1"=="" goto rest_ready
if not defined REST_ARGS set "REST_ARGS=%1"& shift& goto collect_rest
set "REST_ARGS=%REST_ARGS% %1"
shift
goto collect_rest

:rest_ready
if /I "%SUBCMD%"=="backup" (
    "%NODE_EXE%" "%FCC_DIR%\scripts\fcc-backup.mjs" %REST_ARGS%
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="start" goto cli_start
if /I "%SUBCMD%"=="stop" (
    call "%FCC_DIR%\scripts\stop-panel.bat"
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="status" (
    call "%FCC_DIR%\scripts\panel-status.bat"
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="logs" (
    call "%FCC_DIR%\scripts\show-logs.bat"
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="install-service" (
    call "%FCC_DIR%\scripts\install-service.bat" install %REST_ARGS%
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="remove-service" (
    call "%FCC_DIR%\scripts\install-service.bat" remove %REST_ARGS%
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="start-service" (
    call "%FCC_DIR%\scripts\install-service.bat" start %REST_ARGS%
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="stop-service" (
    call "%FCC_DIR%\scripts\install-service.bat" stop %REST_ARGS%
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="service-status" (
    call "%FCC_DIR%\scripts\install-service.bat" status
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="update" (
    call "%FCC_DIR%\scripts\update-panel.bat" %REST_ARGS%
    exit /b !ERRORLEVEL!
)
if /I "%SUBCMD%"=="caddy" goto cli_caddy

echo ERROR: Unknown command "%SUBCMD%".
echo Run "Start.bat --help" for usage.
exit /b 1

:cli_start
set "CLI_FG=0"
set "CLI_QUIET=0"
call :parse_cli_start_args %REST_ARGS%
if errorlevel 1 exit /b 1

call :ensure_port_free %NEST_PORT% Panel
if errorlevel 1 exit /b 1

if not exist "%FCC_DIR%\dist\main.js" (
    echo ERROR: dist\main.js missing. Build first or install a release archive.
    exit /b 1
)
if "%FCC_RELEASE%"=="0" if not exist "%FCC_DIR%\client\dist\index.html" (
    echo ERROR: client\dist\index.html missing. Use StartDEV.bat to build from source.
    exit /b 1
)

if "%CLI_FG%"=="1" (
    "%NODE_EXE%" "%FCC_DIR%\dist\main.js"
    exit /b !ERRORLEVEL!
)

for /f "usebackq delims=" %%V in (`"%NODE_EXE%" "%FCC_DIR%\scripts\read-app-version.mjs" 2^>nul`) do set "APP_VERSION=%%V"
if "%CLI_QUIET%"=="0" (
    echo Starting panel v!APP_VERSION! ...
    echo Open: %PANEL_URL%
)
start "Factorio Control Center" /D "%FCC_DIR%" cmd /k "set FCC_ROOT_DIR=%FCC_ROOT_DIR%&& "%NODE_EXE%" dist\main"
exit /b 0

:parse_cli_start_args
if "%~1"=="" exit /b 0
if /I "%~1"=="--foreground" (
    set "CLI_FG=1"
    shift
    goto parse_cli_start_args
)
if /I "%~1"=="--quiet" (
    set "CLI_QUIET=1"
    shift
    goto parse_cli_start_args
)
if /I "%~1"=="-q" (
    set "CLI_QUIET=1"
    shift
    goto parse_cli_start_args
)
echo ERROR: Unknown option for start: %~1
exit /b 1

:cli_caddy
call :run_cli_caddy %REST_ARGS%
exit /b !ERRORLEVEL!

:run_cli_caddy
set "CADDY_ACTION=%~1"
if not defined CADDY_ACTION set "CADDY_ACTION=menu"
if /I "%CADDY_ACTION%"=="--help" set "CADDY_ACTION=help"
if /I "%CADDY_ACTION%"=="-h" set "CADDY_ACTION=help"
if "%CADDY_ACTION%"=="/?" set "CADDY_ACTION=help"
if not "%~1"=="" shift

set "CADDY_DOMAIN="
set "CADDY_PORT="
set "CADDY_PROXY="
set "CADDY_PS_FLAGS="

:parse_caddy_args
if "%~1"=="" goto invoke_caddy_ps
if /I "%~1"=="--help" (
    set "CADDY_ACTION=help"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="-h" (
    set "CADDY_ACTION=help"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="--yes" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Yes"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="-y" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Yes"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="-Yes" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Yes"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="--force" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Force"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="-Force" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Force"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="--quiet" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Quiet"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="-q" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Quiet"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="-Quiet" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -Quiet"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="--no-http3" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -NoHttp3"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="-NoHttp3" (
    set "CADDY_PS_FLAGS=!CADDY_PS_FLAGS! -NoHttp3"
    shift
    goto parse_caddy_args
)
if /I "%~1"=="--domain" goto opt_caddy_domain
if /I "%~1"=="-Domain" goto opt_caddy_domain
if /I "%~1"=="--port" goto opt_caddy_port
if /I "%~1"=="-Port" goto opt_caddy_port
if /I "%~1"=="--proxy" goto opt_caddy_proxy
if /I "%~1"=="-ProxyType" goto opt_caddy_proxy
set "CUR_CADDY_ARG=%~1"
if "!CUR_CADDY_ARG:~0,1!"=="-" (
    echo ERROR: Unknown option for caddy: %~1
    exit /b 1
)
if not defined CADDY_DOMAIN (
    set "CADDY_DOMAIN=%~1"
    shift
    goto parse_caddy_args
)
echo ERROR: Unexpected argument for caddy: %~1
exit /b 1

:opt_caddy_domain
if "%~2"=="" (
    echo ERROR: Missing value for %~1.
    exit /b 1
)
set "CADDY_DOMAIN=%~2"
shift
shift
goto parse_caddy_args

:opt_caddy_port
if "%~2"=="" (
    echo ERROR: Missing value for %~1.
    exit /b 1
)
set "CADDY_PORT=%~2"
shift
shift
goto parse_caddy_args

:opt_caddy_proxy
if "%~2"=="" (
    echo ERROR: Missing value for %~1.
    exit /b 1
)
set "CADDY_PROXY=%~2"
shift
shift
goto parse_caddy_args

:invoke_caddy_ps
set "CADDY_EXTRA_ARGS="
if defined CADDY_DOMAIN set "CADDY_EXTRA_ARGS=!CADDY_EXTRA_ARGS! -Domain "!CADDY_DOMAIN!""
if defined CADDY_PORT set "CADDY_EXTRA_ARGS=!CADDY_EXTRA_ARGS! -Port "!CADDY_PORT!""
if defined CADDY_PROXY set "CADDY_EXTRA_ARGS=!CADDY_EXTRA_ARGS! -ProxyType "!CADDY_PROXY!""
powershell -NoProfile -ExecutionPolicy Bypass -File "%FCC_DIR%\scripts\manage-caddy.ps1" -Action "%CADDY_ACTION%" !CADDY_EXTRA_ARGS! %CADDY_PS_FLAGS%
exit /b !ERRORLEVEL!

:start_panel
call :ensure_port_free %NEST_PORT% Panel
if errorlevel 1 (
    echo Use option 2 to stop the panel first.
    pause
    goto menu
)
if "%FCC_RELEASE%"=="1" goto start_prod_ready
if exist "%FCC_DIR%\dist\main.js" if exist "%FCC_DIR%\client\dist\index.html" goto start_prod_ready
echo.
echo Build not found. Use StartDEV.bat to build from source, or install a release archive.
pause
goto menu

:start_prod_ready
if not exist "%FCC_DIR%\dist\main.js" (
    echo ERROR: dist\main.js missing.
    pause
    goto menu
)
for /f "usebackq delims=" %%V in (`"%NODE_EXE%" "%FCC_DIR%\scripts\read-app-version.mjs" 2^>nul`) do set "APP_VERSION=%%V"
echo.
echo Starting panel v!APP_VERSION! ...
echo Open: %PANEL_URL%
start "Factorio Control Center" /D "%FCC_DIR%" cmd /k "set FCC_ROOT_DIR=%FCC_ROOT_DIR%&& "%NODE_EXE%" dist\main"
timeout /t 3 /nobreak >nul
pause
goto menu

:stop_panel
echo.
call "%FCC_DIR%\scripts\stop-panel.bat"
pause
goto menu

:install_service
call :require_admin
if errorlevel 1 pause & goto menu
echo.
call "%FCC_DIR%\scripts\install-service.bat" install
pause
goto menu

:remove_service
call :require_admin
if errorlevel 1 pause & goto menu
echo.
call "%FCC_DIR%\scripts\install-service.bat" remove
pause
goto menu

:start_service
echo.
call "%FCC_DIR%\scripts\install-service.bat" start
pause
goto menu

:stop_service
echo.
call "%FCC_DIR%\scripts\install-service.bat" stop
pause
goto menu

:update_panel
call :require_admin
if errorlevel 1 pause & goto menu
echo.
call "%FCC_DIR%\scripts\update-panel.bat"
pause
goto menu

:show_logs
call "%FCC_DIR%\scripts\show-logs.bat"
goto menu

:panel_status
call "%FCC_DIR%\scripts\panel-status.bat"
pause
goto menu

:manage_caddy
call :require_admin
if errorlevel 1 pause & goto menu
powershell -NoProfile -ExecutionPolicy Bypass -File "%FCC_DIR%\scripts\manage-caddy.ps1" menu
call "%FCC_DIR%\scripts\load-bind-port.bat"
goto menu

:manage_backups
"%NODE_EXE%" "%FCC_DIR%\scripts\fcc-backup.mjs"
goto menu

:require_admin
net session >nul 2>&1
if errorlevel 1 (
    echo.
    echo ERROR: This action requires Administrator rights.
    echo Right-click Start.bat -^> Run as administrator.
    exit /b 1
)
exit /b 0

:detect_release
set "FCC_RELEASE=0"
if exist "%FCC_DIR%\client\dist\index.html" if not exist "%FCC_DIR%\client\package.json" set "FCC_RELEASE=1"
exit /b 0

:ensure_deps
if exist "%FCC_DIR%\node_modules\dotenv\package.json" exit /b 0
echo Installing dependencies...
if "%FCC_RELEASE%"=="1" (
    call npm ci --omit=dev --ignore-scripts
) else (
    call npm install
)
exit /b 0

:ensure_port_free
set "CHECK_PORT=%~1"
set "CHECK_NAME=%~2"
if not defined CHECK_PORT exit /b 2
if not defined CHECK_NAME set "CHECK_NAME=Process"
set "LISTEN_PID="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr "LISTENING" ^| findstr /C:":%CHECK_PORT% "') do set "LISTEN_PID=%%P"
if defined LISTEN_PID (
    echo %CHECK_NAME% already on port %CHECK_PORT% ^(PID !LISTEN_PID!^)
    exit /b 1
)
exit /b 0
