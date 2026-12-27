@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
for %%I in ("%SCRIPT_DIR%\..") do set "FCC_DIR=%%~fI"
if "%FCC_DIR:~-1%"=="\" set "FCC_DIR=%FCC_DIR:~0,-1%"

set "NSSM_EXE=%SCRIPT_DIR%\nssm\nssm.exe"
set "SERVICE_NAME=FactorioControlCenter"
set "DISPLAY_NAME=Factorio Control Center"

set "ACTION="
set "OPT_HOST="
set "OPT_PORT="
set "OPT_PUBLIC_URL="
set "OPT_PUBLIC_HOST="
set "OPT_PUBLIC_PORT="
set "OPT_DATA_DIR="
set "OPT_NO_CADDY=0"
set "OPT_NO_START=0"
set "OPT_QUIET=0"

if "%~1"=="" (
    set "ACTION=install"
    goto args_done
)

set "FIRST_ARG=%~1"
if /I "%FIRST_ARG%"=="--help" goto show_usage
if /I "%FIRST_ARG%"=="-h" goto show_usage
if /I "%FIRST_ARG%"=="help" goto show_usage
if "%FIRST_ARG%"=="/?" goto show_usage

if "%FIRST_ARG:~0,1%"=="-" (
    set "ACTION=install"
    goto parse_flags
)

set "ACTION=%FIRST_ARG%"
shift

:parse_flags
if "%~1"=="" goto args_done
if /I "%~1"=="--help" goto show_usage
if /I "%~1"=="-h" goto show_usage
if "%~1"=="/?" goto show_usage
if /I "%~1"=="--quiet" (
    set "OPT_QUIET=1"
    shift
    goto parse_flags
)
if /I "%~1"=="-q" (
    set "OPT_QUIET=1"
    shift
    goto parse_flags
)
if /I "%~1"=="--no-caddy" (
    set "OPT_NO_CADDY=1"
    shift
    goto parse_flags
)
if /I "%~1"=="--no-start" (
    set "OPT_NO_START=1"
    shift
    goto parse_flags
)
if /I "%~1"=="--host" goto opt_host
if /I "%~1"=="--port" goto opt_port
if /I "%~1"=="--public-url" goto opt_public_url
if /I "%~1"=="--public-host" goto opt_public_host
if /I "%~1"=="--public-port" goto opt_public_port
if /I "%~1"=="--data-dir" goto opt_data_dir
echo ERROR: Unknown option: %~1
echo Run "install-service.bat --help" for usage.
exit /b 1

:opt_host
if "%~2"=="" goto missing_flag_value
set "OPT_HOST=%~2"
shift
shift
goto parse_flags

:opt_port
if "%~2"=="" goto missing_flag_value
set "OPT_PORT=%~2"
shift
shift
goto parse_flags

:opt_public_url
if "%~2"=="" goto missing_flag_value
set "OPT_PUBLIC_URL=%~2"
shift
shift
goto parse_flags

:opt_public_host
if "%~2"=="" goto missing_flag_value
set "OPT_PUBLIC_HOST=%~2"
shift
shift
goto parse_flags

:opt_public_port
if "%~2"=="" goto missing_flag_value
set "OPT_PUBLIC_PORT=%~2"
shift
shift
goto parse_flags

:opt_data_dir
if "%~2"=="" goto missing_flag_value
set "OPT_DATA_DIR=%~2"
shift
shift
goto parse_flags

:missing_flag_value
echo ERROR: Missing value for %~1.
exit /b 1

:args_done
if /I "%ACTION%"=="install" goto do_install
if /I "%ACTION%"=="remove" goto do_remove
if /I "%ACTION%"=="start" goto do_start
if /I "%ACTION%"=="stop" goto do_stop
if /I "%ACTION%"=="status" goto do_status
echo ERROR: Unknown action: %ACTION%
goto show_usage_err

:show_usage
echo.
echo Factorio Control Center - Windows Service ^(NSSM^)
echo.
echo Usage:
echo   install-service.bat install [options]   ^(Administrator^)
echo   install-service.bat remove  [--quiet]   ^(Administrator^)
echo   install-service.bat start   [--quiet]
echo   install-service.bat stop    [--quiet]
echo   install-service.bat status
echo.
echo Install options:
echo   --host ^<ip^>          Bind address written to .env ^(e.g. 127.0.0.1^)
echo   --port ^<port^>        TCP port written to .env ^(e.g. 8080^)
echo   --public-url ^<url^>   Public panel URL written to .env ^(PUBLIC_URL^)
echo   --public-host ^<host^> Public hostname written to .env
echo   --public-port ^<port^> Public port written to .env
echo   --data-dir ^<path^>    Custom FCC_DATA_DIR passed to the service
echo   --no-caddy           Skip Caddy configuration ^(explicit flag for automation^)
echo   --no-start           Install the service without starting it
echo   --quiet, -q          Suppress non-error output
echo.
exit /b 0

:show_usage_err
call :show_usage
exit /b 1

:require_admin
net session >nul 2>&1
if errorlevel 1 (
    echo ERROR: Run as Administrator ^(right-click Start.bat^).
    exit /b 1
)
exit /b 0

:ensure_nssm
if exist "%NSSM_EXE%" exit /b 0
echo ERROR: scripts\nssm\nssm.exe not found. Reinstall from a release archive.
exit /b 1

:find_node
if exist "%SCRIPT_DIR%\check-node.bat" (
    call "%SCRIPT_DIR%\check-node.bat" --prefer-system
    if errorlevel 1 exit /b 1
) else (
    set "NODE_EXE="
    if exist "%FCC_DIR%\runtime\node.exe" set "NODE_EXE=%FCC_DIR%\runtime\node.exe"
    if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
    if not defined NODE_EXE (
        for /f "delims=" %%N in ('where node 2^>nul') do (
            if not defined NODE_EXE set "NODE_EXE=%%N"
        )
    )
    if not defined NODE_EXE (
        echo ERROR: Node.js 24 not found. Install via: winget install OpenJS.NodeJS.24
        exit /b 1
    )
)
if not exist "%FCC_DIR%\dist\main.js" (
    echo ERROR: dist\main.js not found.
    exit /b 1
)
exit /b 0

:apply_env_options
set "NEED_ENV_UPDATE=0"
if defined OPT_HOST set "NEED_ENV_UPDATE=1"
if defined OPT_PORT set "NEED_ENV_UPDATE=1"
if defined OPT_PUBLIC_URL set "NEED_ENV_UPDATE=1"
if defined OPT_PUBLIC_HOST set "NEED_ENV_UPDATE=1"
if defined OPT_PUBLIC_PORT set "NEED_ENV_UPDATE=1"
if "%NEED_ENV_UPDATE%"=="0" exit /b 0

if not exist "%SCRIPT_DIR%\set-env.mjs" (
    echo ERROR: scripts\set-env.mjs not found.
    exit /b 1
)

set "SET_ENV_ARGS=--file "%FCC_DIR%\.env""
if defined OPT_HOST set "SET_ENV_ARGS=!SET_ENV_ARGS! --host "!OPT_HOST!""
if defined OPT_PORT set "SET_ENV_ARGS=!SET_ENV_ARGS! --port "!OPT_PORT!""
if defined OPT_PUBLIC_URL set "SET_ENV_ARGS=!SET_ENV_ARGS! --public-url "!OPT_PUBLIC_URL!""
if defined OPT_PUBLIC_HOST set "SET_ENV_ARGS=!SET_ENV_ARGS! --public-host "!OPT_PUBLIC_HOST!""
if defined OPT_PUBLIC_PORT set "SET_ENV_ARGS=!SET_ENV_ARGS! --public-port "!OPT_PUBLIC_PORT!""

"%NODE_EXE%" "%SCRIPT_DIR%\set-env.mjs" !SET_ENV_ARGS!
if errorlevel 1 exit /b 1
exit /b 0

:stop_and_delete_service
sc query "%SERVICE_NAME%" >nul 2>&1
if errorlevel 1 exit /b 0
if exist "%NSSM_EXE%" (
    "%NSSM_EXE%" stop "%SERVICE_NAME%" >nul 2>&1
    "%NSSM_EXE%" remove "%SERVICE_NAME%" confirm >nul 2>&1
) else (
    sc stop "%SERVICE_NAME%" >nul 2>&1
    timeout /t 3 /nobreak >nul
    sc delete "%SERVICE_NAME%" >nul 2>&1
)
timeout /t 2 /nobreak >nul
exit /b 0

:do_install
call :require_admin
if errorlevel 1 exit /b 1
call :ensure_nssm
if errorlevel 1 exit /b 1
call :find_node
if errorlevel 1 exit /b 1
call :apply_env_options
if errorlevel 1 exit /b 1

set "MAIN_JS=%FCC_DIR%\dist\main.js"
if not exist "%FCC_DIR%\logs" mkdir "%FCC_DIR%\logs"

call :stop_and_delete_service

"%NSSM_EXE%" install "%SERVICE_NAME%" "%NODE_EXE%" "\"%MAIN_JS%\"" >nul
if errorlevel 1 (
    echo ERROR: nssm install failed.
    exit /b 1
)
"%NSSM_EXE%" set "%SERVICE_NAME%" AppDirectory "%FCC_DIR%" >nul
"%NSSM_EXE%" set "%SERVICE_NAME%" DisplayName "%DISPLAY_NAME%" >nul
"%NSSM_EXE%" set "%SERVICE_NAME%" Description "Factorio Control Center web panel" >nul
"%NSSM_EXE%" set "%SERVICE_NAME%" Start SERVICE_AUTO_START >nul
if defined OPT_DATA_DIR (
    "%NSSM_EXE%" set "%SERVICE_NAME%" AppEnvironmentExtra "FCC_ROOT_DIR=%FCC_DIR%" "FCC_DATA_DIR=%OPT_DATA_DIR%" "NODE_ENV=production" >nul
) else (
    "%NSSM_EXE%" set "%SERVICE_NAME%" AppEnvironmentExtra "FCC_ROOT_DIR=%FCC_DIR%" "NODE_ENV=production" >nul
)
"%NSSM_EXE%" set "%SERVICE_NAME%" AppStdout "%FCC_DIR%\logs\service.stdout.log" >nul
"%NSSM_EXE%" set "%SERVICE_NAME%" AppStderr "%FCC_DIR%\logs\service.stderr.log" >nul
"%NSSM_EXE%" set "%SERVICE_NAME%" AppRotateFiles 1 >nul
"%NSSM_EXE%" set "%SERVICE_NAME%" AppRotateOnline 1 >nul
"%NSSM_EXE%" set "%SERVICE_NAME%" AppRotateBytes 5242880 >nul

if "%OPT_NO_START%"=="1" goto after_install_start
"%NSSM_EXE%" start "%SERVICE_NAME%" >nul
if errorlevel 1 (
    echo.
    echo ERROR: Service created but start failed. Check logs\service.stderr.log
    exit /b 1
)

:after_install_start

if "%OPT_QUIET%"=="0" (
    echo.
    if "%OPT_NO_START%"=="1" (
        echo Windows Service installed ^(not started due to --no-start^).
    ) else (
        echo Windows Service installed and started.
    )
    echo   Name:   %DISPLAY_NAME% ^(%SERVICE_NAME%^)
    echo   Folder: %FCC_DIR%
    echo   Node:   %NODE_EXE% ^(%NODE_VERSION%^)
    if defined OPT_DATA_DIR echo   Data:   %OPT_DATA_DIR%
    echo   Starts at boot without user logon.
    echo   Manage: services.msc
    echo.
    echo Note: Node.js cannot run as a native Windows service via sc.exe alone.
    echo NSSM wraps node.exe so the panel can start from services.msc.
)
exit /b 0

:do_remove
call :require_admin
if errorlevel 1 exit /b 1
call :stop_and_delete_service
if "%OPT_QUIET%"=="0" echo Windows Service removed.
exit /b 0

:do_start
sc query "%SERVICE_NAME%" >nul 2>&1
if errorlevel 1 (
    echo ERROR: Service is not installed. Run install first.
    exit /b 1
)
if exist "%NSSM_EXE%" (
    if "%OPT_QUIET%"=="1" (
        "%NSSM_EXE%" start "%SERVICE_NAME%" >nul
    ) else (
        "%NSSM_EXE%" start "%SERVICE_NAME%"
    )
) else (
    if "%OPT_QUIET%"=="1" (
        sc start "%SERVICE_NAME%" >nul
    ) else (
        sc start "%SERVICE_NAME%"
    )
)
if errorlevel 1 (
    echo ERROR: start failed. Check logs\service.stderr.log
    exit /b 1
)
if "%OPT_QUIET%"=="0" echo Service started.
exit /b 0

:do_stop
sc query "%SERVICE_NAME%" >nul 2>&1
if errorlevel 1 (
    echo ERROR: Service is not installed. Run install first.
    exit /b 1
)
sc query "%SERVICE_NAME%" | findstr /I "RUNNING" >nul 2>&1
if errorlevel 1 (
    if "%OPT_QUIET%"=="0" echo Service is not running.
    exit /b 0
)
if exist "%NSSM_EXE%" (
    if "%OPT_QUIET%"=="1" (
        "%NSSM_EXE%" stop "%SERVICE_NAME%" >nul
    ) else (
        "%NSSM_EXE%" stop "%SERVICE_NAME%"
    )
) else (
    if "%OPT_QUIET%"=="1" (
        sc stop "%SERVICE_NAME%" >nul
    ) else (
        sc stop "%SERVICE_NAME%"
    )
)
if errorlevel 1 (
    echo ERROR: stop failed.
    exit /b 1
)
if "%OPT_QUIET%"=="0" echo Service stopped.
exit /b 0

:do_status
sc query "%SERVICE_NAME%"
if errorlevel 1 (
    echo.
    echo Service '%DISPLAY_NAME%' is not installed.
)
exit /b 0
