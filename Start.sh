#!/usr/bin/env bash
set -u

SOURCE_PATH="${BASH_SOURCE[0]}"
if command -v readlink >/dev/null 2>&1; then
  RESOLVED_PATH="$(readlink -f "$SOURCE_PATH" 2>/dev/null || true)"
  if [[ -n "$RESOLVED_PATH" ]]; then
    SOURCE_PATH="$RESOLVED_PATH"
  fi
fi
SCRIPT_DIR="$(cd "$(dirname "$SOURCE_PATH")" && pwd)"
FCC_DIR="$SCRIPT_DIR"
FCC_ROOT_DIR="$FCC_DIR"
# shellcheck source=scripts/linux-systemd.sh
source "$FCC_DIR/scripts/linux-systemd.sh"
NEST_PORT=8080
PANEL_URL=""
FCC_RELEASE=0

load_bind_port() {
  export FCC_ROOT_DIR="$FCC_DIR"
  if command -v node >/dev/null 2>&1; then
    NEST_PORT="$(node "$FCC_DIR/scripts/read-bind-port.mjs" 2>/dev/null || echo 8080)"
  fi
  local caddy_domain=""
  if [[ -f "$FCC_DIR/scripts/manage-caddy.sh" ]]; then
    caddy_domain="$(bash "$FCC_DIR/scripts/manage-caddy.sh" current-domain 2>/dev/null || true)"
  fi
  if [[ -n "$caddy_domain" ]]; then
    PANEL_URL="https://${caddy_domain}/ (local 127.0.0.1:${NEST_PORT})"
  elif [[ "$NEST_PORT" == "80" ]]; then
    PANEL_URL="http://127.0.0.1/"
  elif [[ "$NEST_PORT" == "443" ]]; then
    PANEL_URL="https://127.0.0.1/"
  else
    PANEL_URL="http://127.0.0.1:${NEST_PORT}/"
  fi
}

port_listen_pid() {
  local port="$1"
  local pid=""
  if command -v lsof >/dev/null 2>&1; then
    pid="$(lsof -ti ":${port}" -sTCP:LISTEN 2>/dev/null | head -n 1 || true)"
  elif command -v ss >/dev/null 2>&1; then
    pid="$(ss -tlnp 2>/dev/null | awk -v p=":${port}\$" '
      $1 == "LISTEN" && $4 ~ p {
        if (match($0, /pid=([0-9]+)/, m)) { print m[1]; exit }
      }')"
  elif command -v fuser >/dev/null 2>&1; then
    pid="$(fuser -n tcp "${port}" 2>/dev/null | tr -s ' ' '\n' | head -n 1 || true)"
  fi
  printf '%s' "$pid"
}

ensure_port_free() {
  local pid
  pid="$(port_listen_pid "$NEST_PORT")"
  if [[ -n "$pid" ]]; then
    echo "Panel already on port ${NEST_PORT} (PID ${pid}). Use option 2 to stop first."
    read -r -p "Press Enter..."
    return 1
  fi
  return 0
}

detect_release() {
  FCC_RELEASE=0
  if [[ -f "$FCC_DIR/client/dist/index.html" && ! -f "$FCC_DIR/client/package.json" ]]; then
    FCC_RELEASE=1
  fi
}

ensure_deps() {
  if [[ -d "$FCC_DIR/node_modules" ]]; then
    return 0
  fi
  ensure_build_tools
  echo "Installing dependencies..."
  if [[ "$FCC_RELEASE" -eq 1 ]]; then
    npm ci --omit=dev
  else
    npm install
  fi
}

start_panel() {
  ensure_port_free || return

  if [[ "$FCC_RELEASE" -ne 1 && ! -f "$FCC_DIR/dist/main.js" ]]; then
    echo
    echo "Build not found. Use ./StartDEV.sh to build from source, or install a release archive."
    read -r -p "Press Enter..."
    return
  fi

  if [[ ! -f "$FCC_DIR/dist/main.js" || ! -f "$FCC_DIR/client/dist/index.html" ]]; then
    echo "ERROR: Release build incomplete."
    read -r -p "Press Enter..."
    return
  fi

  local app_version
  app_version="$(node "$FCC_DIR/scripts/read-app-version.mjs" 2>/dev/null || echo '?')"
  echo
  echo "Starting panel v${app_version}..."
  echo "Open: ${PANEL_URL}"
  (
    cd "$FCC_DIR"
    export FCC_ROOT_DIR="$FCC_ROOT_DIR"
    exec node dist/main.js
  ) &
  sleep 3
  read -r -p "Press Enter..."
}

if [[ ! -f "$FCC_DIR/package.json" ]]; then
  echo "ERROR: package.json not found at $FCC_DIR"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js not found. Install Node.js 24 or higher."
  exit 1
fi

NODE_VERSION=$(node -v 2>/dev/null | sed 's/v//' | cut -d. -f1)
if [ -z "$NODE_VERSION" ] || [ "$NODE_VERSION" -lt 24 ]; then
  echo "ERROR: Node.js version 24 or higher is required. Found version: $NODE_VERSION"
  exit 1
fi

ensure_linux_executables "$FCC_DIR"
ensure_fcc_cli_command "$FCC_DIR" 0

cd "$FCC_DIR"
detect_release
ensure_deps

if [[ "$FCC_RELEASE" -eq 1 && -d "$FCC_DIR/node_modules/better-sqlite3" ]]; then
  if ! node -e "const D = require('better-sqlite3'); new D(':memory:').close();" >/dev/null 2>&1; then
    echo "ERROR: Native module (better-sqlite3) failed to load under Node.js $(node -v 2>/dev/null || echo 'unknown')."
    echo "This release archive bundles binaries built for Node.js 24.x ABI."
    echo "Fix: run 'npm rebuild better-sqlite3' inside $FCC_DIR, or install Node.js 24."
    exit 1
  fi
fi

if [[ "${1:-}" == "backup" ]]; then
  shift
  export FCC_ROOT_DIR="$FCC_ROOT_DIR"
  exec node "$FCC_DIR/scripts/fcc-backup.mjs" "$@"
fi

while true; do
  load_bind_port
  UPDATE_MSG="$(node "$FCC_DIR/scripts/check-update.mjs" 2>/dev/null || true)"
  if [[ -n "$UPDATE_MSG" ]]; then
    UPDATE_MSG=" $UPDATE_MSG"
  fi
  clear
  echo
  echo " Factorio Control Center${UPDATE_MSG}"
  echo " -----------------------"
  echo " Panel: ${PANEL_URL}"
  echo " Menu:  fcc"
  echo
  echo "  1. Start panel"
  echo "  2. Stop panel"
  echo "  3. Install service"
  echo "  4. Remove service"
  echo "  5. Start service"
  echo "  6. Stop service"
  echo "  7. Update panel"
  echo "  8. Show panel log"
  echo "  9. Status"
  echo " 10. HTTPS / Domain (Caddy)"
  echo " 11. Backup / Restore (CLI)"
  echo " 12. Exit"
  echo
  read -r -p "Choose [1-12]: " ACTION

  case "$ACTION" in
    1) start_panel ;;
    2)
      echo
      bash "$FCC_DIR/scripts/stop-panel.sh"
      read -r -p "Press Enter..."
      ;;
    3)
      echo
      bash "$FCC_DIR/scripts/install-service.sh" install --default
      read -r -p "Press Enter..."
      ;;
    4)
      echo
      bash "$FCC_DIR/scripts/install-service.sh" remove --auto
      read -r -p "Press Enter..."
      ;;
    5)
      echo
      bash "$FCC_DIR/scripts/install-service.sh" start --auto
      read -r -p "Press Enter..."
      ;;
    6)
      echo
      bash "$FCC_DIR/scripts/install-service.sh" stop --auto
      read -r -p "Press Enter..."
      ;;
    7)
      echo
      bash "$FCC_DIR/scripts/update-panel.sh"
      read -r -p "Press Enter..."
      ;;
    8) bash "$FCC_DIR/scripts/show-logs.sh" ;;
    9)
      bash "$FCC_DIR/scripts/panel-status.sh"
      read -r -p "Press Enter..."
      ;;
    10) bash "$FCC_DIR/scripts/manage-caddy.sh" menu ;;
    11)
      FCC_ROOT_DIR="$FCC_ROOT_DIR" node "$FCC_DIR/scripts/fcc-backup.mjs"
      ;;
    12) exit 0 ;;
    *) ;;
  esac
done
