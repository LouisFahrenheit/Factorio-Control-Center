#!/usr/bin/env bash
# Shared helpers for systemd system units (root vs sudo).

is_root() {
  [[ "$(id -u)" -eq 0 ]]
}

systemctl_system() {
  if is_root; then
    systemctl "$@"
  else
    sudo systemctl "$@"
  fi
}

default_service_scope() {
  if is_root; then
    echo system
  else
    echo user
  fi
}

service_scope_hint() {
  if is_root; then
    echo "Running as root: using system service"
  fi
}

ensure_linux_executables() {
  local fcc_dir="${1:-}"
  [[ -z "$fcc_dir" ]] && return 0
  if [[ -f "$fcc_dir/Start.sh" ]]; then
    chmod +x "$fcc_dir/Start.sh" 2>/dev/null || true
  fi
  if [[ -d "$fcc_dir/scripts" ]]; then
    chmod +x "$fcc_dir"/scripts/*.sh 2>/dev/null || true
  fi
}

is_managed_fcc_launcher() {
  local target="${1:-}"
  [[ ! -e "$target" && ! -L "$target" ]] && return 0
  [[ -f "$target" ]] && grep -q "Managed by Factorio Control Center" "$target" 2>/dev/null
}

build_fcc_launcher_content() {
  local fcc_dir="$1"
  local escaped_dir
  escaped_dir="$(printf '%q' "$fcc_dir")"
  cat <<EOF
#!/usr/bin/env bash
# Managed by Factorio Control Center
FCC_DIR=${escaped_dir}
if [[ ! -f "\$FCC_DIR/Start.sh" ]]; then
  echo "ERROR: Factorio Control Center not found at \$FCC_DIR" >&2
  exit 1
fi
if [[ "\$(id -u)" -ne 0 && ! -w "\$FCC_DIR" ]] && command -v sudo >/dev/null 2>&1; then
  exec sudo bash "\$FCC_DIR/Start.sh" "\$@"
fi
exec bash "\$FCC_DIR/Start.sh" "\$@"
EOF
}

ensure_fcc_cli_command() {
  local fcc_dir="${1:-}"
  local allow_sudo_prompt="${2:-0}"
  [[ -z "$fcc_dir" || ! -f "$fcc_dir/Start.sh" ]] && return 0

  # Skip dev source checkouts where StartDEV.sh and client/package.json exist together
  if [[ -f "$fcc_dir/StartDEV.sh" && -f "$fcc_dir/client/package.json" ]]; then
    return 0
  fi

  local content sys_bin="/usr/local/bin/fcc" usr_bin="/usr/bin/fcc"
  content="$(build_fcc_launcher_content "$fcc_dir")"

  if ! is_managed_fcc_launcher "$sys_bin"; then
    return 0
  fi

  if [[ -f "$sys_bin" && -x "$sys_bin" ]] && [[ "$(cat "$sys_bin" 2>/dev/null || true)" == "$content" ]]; then
    if is_root && [[ ! -e "$usr_bin" && ! -L "$usr_bin" ]]; then
      ln -sf "$sys_bin" "$usr_bin" 2>/dev/null || true
    fi
    return 0
  fi

  if is_root || [[ -w "/usr/local/bin" ]]; then
    mkdir -p /usr/local/bin 2>/dev/null || true
    if printf '%s\n' "$content" >"$sys_bin" 2>/dev/null; then
      chmod 0755 "$sys_bin" 2>/dev/null || true
      if is_root && { [[ ! -e "$usr_bin" && ! -L "$usr_bin" ]] || [[ "$(readlink "$usr_bin" 2>/dev/null || true)" == "$sys_bin" ]]; }; then
        ln -sf "$sys_bin" "$usr_bin" 2>/dev/null || true
      fi
      return 0
    fi
  elif command -v sudo >/dev/null 2>&1 && { [[ "$allow_sudo_prompt" == "1" ]] || sudo -n true >/dev/null 2>&1; }; then
    local tmp_bin
    tmp_bin="$(mktemp 2>/dev/null || echo "/tmp/fcc-cli.$$")"
    printf '%s\n' "$content" >"$tmp_bin"
    if sudo mkdir -p /usr/local/bin 2>/dev/null && sudo install -m 0755 "$tmp_bin" "$sys_bin" 2>/dev/null; then
      rm -f "$tmp_bin"
      if sudo test ! -e "$usr_bin" -a ! -L "$usr_bin" 2>/dev/null || [[ "$(readlink "$usr_bin" 2>/dev/null || true)" == "$sys_bin" ]]; then
        sudo ln -sf "$sys_bin" "$usr_bin" 2>/dev/null || true
      fi
      return 0
    fi
    rm -f "$tmp_bin"
  fi

  # Unprivileged fallback: ~/.local/bin/fcc + shell rc alias for SSH/console sessions
  if [[ -n "${HOME:-}" && -d "$HOME" ]]; then
    local local_bin="$HOME/.local/bin/fcc"
    mkdir -p "$HOME/.local/bin" 2>/dev/null || true
    if is_managed_fcc_launcher "$local_bin"; then
      printf '%s\n' "$content" >"$local_bin" 2>/dev/null || true
      chmod 0755 "$local_bin" 2>/dev/null || true
    fi
    local rc alias_line="alias fcc=\"$local_bin\" # Managed by Factorio Control Center"
    for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do
      [[ -f "$rc" ]] || continue
      if grep -q "# Managed by Factorio Control Center" "$rc" 2>/dev/null; then
        sed -i "s|^alias fcc=.*# Managed by Factorio Control Center\$|${alias_line}|" "$rc" 2>/dev/null || true
      else
        printf '\n%s\n' "$alias_line" >>"$rc" 2>/dev/null || true
      fi
    done
  fi
}

ensure_build_tools() {
  if command -v make >/dev/null 2>&1 && (command -v g++ >/dev/null 2>&1 || command -v gcc >/dev/null 2>&1); then
    return 0
  fi
  echo "Build tools (make/g++) not found. Installing for native dependencies..."
  if is_root; then
    if command -v apt-get >/dev/null 2>&1; then
      apt-get update -qq && apt-get install -y build-essential
    elif command -v dnf >/dev/null 2>&1; then
      dnf install -y make gcc-c++
    elif command -v yum >/dev/null 2>&1; then
      yum install -y make gcc-c++
    elif command -v pacman >/dev/null 2>&1; then
      pacman -Sy --noconfirm base-devel
    elif command -v apk >/dev/null 2>&1; then
      apk add --no-cache build-base python3
    fi
  elif command -v sudo >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
      sudo apt-get update -qq && sudo apt-get install -y build-essential
    elif command -v dnf >/dev/null 2>&1; then
      sudo dnf install -y make gcc-c++
    elif command -v yum >/dev/null 2>&1; then
      sudo yum install -y make gcc-c++
    elif command -v pacman >/dev/null 2>&1; then
      sudo pacman -Sy --noconfirm base-devel
    elif command -v apk >/dev/null 2>&1; then
      sudo apk add --no-cache build-base python3
    fi
  else
    echo "WARNING: make or g++ is missing. If native compilation fails, please install build-essential or gcc-c++."
  fi
}

user_systemd_env() {
  if is_root; then
    return 0
  fi
  local uid=""
  uid="$(id -u 2>/dev/null || true)"
  [[ -n "$uid" ]] || return 0
  if [[ -z "${XDG_RUNTIME_DIR:-}" && -d "/run/user/${uid}" ]]; then
    export XDG_RUNTIME_DIR="/run/user/${uid}"
  fi
}

systemctl_user() {
  user_systemd_env
  systemctl --user "$@"
}
