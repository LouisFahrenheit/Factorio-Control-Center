#!/usr/bin/env bash
# Stop panel process and optional systemd service, waiting gracefully for Factorio map saves.
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FCC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=linux-systemd.sh
source "$SCRIPT_DIR/linux-systemd.sh"

user_systemd_env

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

is_fcc_pid() {
  local pid="$1"
  [[ -z "$pid" ]] && return 1

  local cmdline=""
  if [[ -r "/proc/${pid}/cmdline" ]]; then
    cmdline="$(tr '\0' ' ' < "/proc/${pid}/cmdline" 2>/dev/null || true)"
  elif command -v ps >/dev/null 2>&1; then
    cmdline="$(ps -p "$pid" -o args= 2>/dev/null || true)"
  fi

  if [[ "$cmdline" == *"Factorio Control Center"* || "$cmdline" == *"dist/main"* || "$cmdline" == *"$FCC_DIR"* ]]; then
    return 0
  fi

  if [[ -L "/proc/${pid}/cwd" ]]; then
    local proc_cwd=""
    proc_cwd="$(readlink -f "/proc/${pid}/cwd" 2>/dev/null || true)"
    if [[ -n "$proc_cwd" && "$proc_cwd" == "$FCC_DIR" ]]; then
      return 0
    fi
  fi

  return 1
}

wait_pid_exit() {
  local pid="$1"
  local max_sec="${2:-40}"
  local elapsed=0
  while kill -0 "$pid" 2>/dev/null; do
    if (( elapsed >= max_sec )); then
      return 1
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  return 0
}

stopped=0
SERVICE_NAME="factorio-control-center"

if ! is_root && [[ -f "$HOME/.config/systemd/user/${SERVICE_NAME}.service" ]]; then
  state="$(systemctl_user show -p ActiveState --value "$SERVICE_NAME" 2>/dev/null || true)"
  if [[ "$state" == "active" || "$state" == "activating" ]]; then
    echo "Stopping systemd user service (waiting for running Factorio saves)..."
    systemctl_user stop "$SERVICE_NAME" || true
    stopped=1
  fi
fi

if [[ -f "/etc/systemd/system/${SERVICE_NAME}.service" ]]; then
  state="$(systemctl show -p ActiveState --value "$SERVICE_NAME" 2>/dev/null || true)"
  if [[ "$state" == "active" || "$state" == "activating" ]]; then
    echo "Stopping systemd system service (waiting for running Factorio saves)..."
    systemctl_system stop "$SERVICE_NAME" || true
    stopped=1
  fi
fi

nest_port=8080
if command -v node >/dev/null 2>&1; then
  nest_port="$(node "$FCC_DIR/scripts/read-bind-port.mjs" 2>/dev/null || echo 8080)"
fi

pid="$(port_listen_pid "$nest_port")"
if [[ -n "$pid" ]] && is_fcc_pid "$pid"; then
  echo "Stopping FCC panel process on port ${nest_port} (PID ${pid})..."
  kill -TERM "$pid" 2>/dev/null || true
  if ! wait_pid_exit "$pid" 40; then
    echo "Process ${pid} did not exit within 40s; sending SIGKILL..."
    kill -KILL "$pid" 2>/dev/null || true
  fi
  stopped=1
fi

if [[ "$stopped" -eq 1 ]]; then
  echo "Done."
else
  echo "Panel is not running."
fi
