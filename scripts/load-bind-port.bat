@echo off
rem Sets NEST_PORT, PANEL_URL, NEST_URL from .env / SQLite (via read-bind-port.mjs).
set "NEST_PORT=8080"
if defined FCC_DIR set "FCC_ROOT_DIR=%FCC_DIR%"
if not defined FCC_ROOT_DIR set "FCC_ROOT_DIR=%~dp0.."
set "LBP_NODE=%NODE_EXE%"
if not defined LBP_NODE if defined FCC_NODE_EXE set "LBP_NODE=%FCC_NODE_EXE%"
if not defined LBP_NODE if exist "%FCC_ROOT_DIR%\runtime\node.exe" set "LBP_NODE=%FCC_ROOT_DIR%\runtime\node.exe"
if not defined LBP_NODE set "LBP_NODE=node"
for /f "usebackq delims=" %%P in (`"%LBP_NODE%" "%~dp0read-bind-port.mjs" 2^>nul`) do set "NEST_PORT=%%P"
set "LBP_NODE="
if "%NEST_PORT%"=="80" (
  set "PANEL_URL=http://127.0.0.1/"
  set "NEST_URL=http://127.0.0.1/"
) else if "%NEST_PORT%"=="443" (
  set "PANEL_URL=https://127.0.0.1/"
  set "NEST_URL=https://127.0.0.1/"
) else (
  set "PANEL_URL=http://127.0.0.1:%NEST_PORT%/"
  set "NEST_URL=http://127.0.0.1:%NEST_PORT%/"
)
set "CADDY_DOMAIN="
if exist "%FCC_ROOT_DIR%\caddy\Caddyfile" (
  for /f "usebackq tokens=2* delims=:" %%A in (`findstr /b /c:"# Domain:" "%FCC_ROOT_DIR%\caddy\Caddyfile" 2^>nul`) do (
    for /f "tokens=* delims= " %%D in ("%%A") do set "CADDY_DOMAIN=%%D"
  )
)
if defined CADDY_DOMAIN set "PANEL_URL=https://%CADDY_DOMAIN%/ (local 127.0.0.1:%NEST_PORT%)"
