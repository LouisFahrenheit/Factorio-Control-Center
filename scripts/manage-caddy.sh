#!/usr/bin/env bash
# Manage automatic HTTPS reverse proxy via Caddy for Factorio Control Center.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FCC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=linux-systemd.sh
source "$SCRIPT_DIR/linux-systemd.sh"

CADDY_MAIN="/etc/caddy/Caddyfile"
CADDY_CONF_DIR="/etc/caddy/conf.d"
CADDY_FCC_CONF="${CADDY_CONF_DIR}/fcc.caddy"
SERVICE_NAME="factorio-control-center"
USER_UNIT="${HOME:-/root}/.config/systemd/user/${SERVICE_NAME}.service"
SYSTEM_UNIT="/etc/systemd/system/${SERVICE_NAME}.service"

run_priv() {
  if is_root; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "ERROR: Root or sudo privileges are required to configure Caddy." >&2
    return 1
  fi
}

read_fcc_port() {
  export FCC_ROOT_DIR="$FCC_DIR"
  local port="8080"
  if command -v node >/dev/null 2>&1; then
    port="$(node "$FCC_DIR/scripts/read-bind-port.mjs" 2>/dev/null || echo 8080)"
  fi
  if ! [[ "$port" =~ ^[0-9]+$ ]] || ((port < 1 || port > 65535)); then
    port="8080"
  fi
  printf '%s' "$port"
}

get_current_domain() {
  if [[ -r "$CADDY_FCC_CONF" ]]; then
    sed -n 's/^# Domain: *//p' "$CADDY_FCC_CONF" 2>/dev/null | head -n 1 || true
  elif command -v sudo >/dev/null 2>&1 && sudo -n test -r "$CADDY_FCC_CONF" 2>/dev/null; then
    sudo -n sed -n 's/^# Domain: *//p' "$CADDY_FCC_CONF" 2>/dev/null | head -n 1 || true
  fi
}

normalize_domain() {
  local raw="${1:-}"
  raw="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]' | sed -E 's|^[[:space:]]+||; s|[[:space:]]+$||; s|^https?://||; s|/.*$||; s|:.*$||')"
  printf '%s' "$raw"
}

is_valid_domain() {
  local d="${1:-}"
  [[ "$d" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]
}

set_env_var() {
  local key="$1"
  local val="$2"
  local env_file="$FCC_DIR/.env"
  if [[ ! -f "$env_file" ]]; then
    if [[ -f "$FCC_DIR/.env.example" ]]; then
      cp "$FCC_DIR/.env.example" "$env_file"
    else
      touch "$env_file"
    fi
  fi
  if grep -qE "^${key}=" "$env_file"; then
    sed -i "s|^${key}=.*|${key}=${val}|" "$env_file"
  elif grep -qE "^#[[:space:]]*${key}=" "$env_file"; then
    sed -i "s|^#[[:space:]]*${key}=.*|${key}=${val}|" "$env_file"
  else
    printf '\n%s=%s\n' "$key" "$val" >>"$env_file"
  fi
}

check_ports_80_443() {
  local backend_port="$1"
  local listeners=""
  if command -v ss >/dev/null 2>&1; then
    listeners="$(run_priv ss -H -tlnp '( sport = :80 or sport = :443 )' 2>/dev/null || true)"
  elif command -v lsof >/dev/null 2>&1; then
    listeners="$(run_priv lsof -nP -iTCP:80 -iTCP:443 -sTCP:LISTEN 2>/dev/null | tail -n +2 || true)"
  fi
  [[ -z "$listeners" ]] && return 0

  local foreign="" line proc_name
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    if [[ "$line" == *'"caddy"'* ]] || [[ "$line" =~ ^caddy[[:space:]] ]]; then
      continue
    fi
    if [[ "$line" == *'"node"'* ]] && ((backend_port == 80 || backend_port == 443)); then
      continue
    fi
    foreign+="$line"$'\n'
  done <<<"$listeners"

  [[ -z "$foreign" ]] && return 0

  proc_name="$(printf '%s' "$foreign" | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | sort -u | paste -sd, -)"
  if [[ -z "$proc_name" ]]; then
    proc_name="$(printf '%s' "$foreign" | awk 'NR==1 {print $1}')"
  fi

  echo
  echo "ERROR: Ports 80/443 are already in use by: ${proc_name:-another service}"
  echo "To avoid breaking your existing web server, Caddy was not installed."
  echo "Add a reverse proxy rule to your existing server pointing to 127.0.0.1:${backend_port}."
  echo
  echo "Example Caddyfile snippet:"
  echo "  your.domain.com {"
  echo "      encode zstd gzip"
  echo "      reverse_proxy 127.0.0.1:${backend_port}"
  echo "  }"
  echo
  return 1
}

check_domain_dns() {
  local domain="$1"
  local server_ip="" domain_ip=""

  server_ip="$(curl -fsSL -4 --connect-timeout 4 --max-time 6 https://api.ipify.org 2>/dev/null || curl -fsSL -4 --connect-timeout 4 --max-time 6 https://ifconfig.me 2>/dev/null || curl -fsSL -4 --connect-timeout 4 --max-time 6 https://icanhazip.com 2>/dev/null || true)"
  server_ip="$(printf '%s' "$server_ip" | tr -d '[:space:]')"

  if command -v node >/dev/null 2>&1; then
    domain_ip="$(node -e '
      require("dns").resolve4(process.argv[1], (err, addrs) => {
        if (!err && Array.isArray(addrs) && addrs[0]) process.stdout.write(addrs[0]);
      });
    ' "$domain" 2>/dev/null || true)"
  fi
  if [[ -z "$domain_ip" ]] && command -v getent >/dev/null 2>&1; then
    domain_ip="$(getent ahostsv4 "$domain" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
  fi

  if [[ -z "$server_ip" ]]; then
    echo "WARNING: Could not detect this server's public IPv4 address to verify DNS."
    return 0
  fi

  if [[ "$domain_ip" == "$server_ip" ]]; then
    echo "DNS verified: ${domain} -> ${domain_ip}"
    return 0
  fi

  if [[ -n "$domain_ip" ]] && command -v node >/dev/null 2>&1; then
    local cf_ranges is_cf=""
    cf_ranges="$(curl -fsSL --connect-timeout 4 --max-time 6 https://www.cloudflare.com/ips-v4 2>/dev/null || true)"
    if [[ -n "$cf_ranges" ]]; then
      is_cf="$(printf '%s' "$cf_ranges" | node -e '
        const fs = require("fs");
        const ipToInt = (ip) => ip.split(".").reduce((acc, o) => ((acc << 8) + (parseInt(o, 10) || 0)) >>> 0, 0);
        const target = ipToInt(process.argv[1]);
        const lines = fs.readFileSync(0, "utf8").split(/\r?\n/).filter(Boolean);
        for (const cidr of lines) {
          const [net, bitsStr] = cidr.trim().split("/");
          const bits = parseInt(bitsStr, 10);
          if (!net || !Number.isFinite(bits)) continue;
          const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
          if ((target & mask) === (ipToInt(net) & mask)) {
            process.stdout.write("1");
            break;
          }
        }
      ' "$domain_ip" 2>/dev/null || true)"
    fi
    if [[ "$is_cf" == "1" ]]; then
      echo "DNS verified: ${domain} is proxied through Cloudflare (${domain_ip})."
      echo "Tip: Set Cloudflare SSL/TLS encryption mode to 'Full (strict)'."
      return 0
    fi
  fi

  echo
  echo "WARNING: DNS A-record mismatch for ${domain}"
  echo "  Domain resolves to: ${domain_ip:-<not resolved>}"
  echo "  Server public IP:   ${server_ip}"
  echo "Let's Encrypt certificate issuance will fail until the domain points to this server."
  read -r -p "Continue anyway? [y/N]: " confirm
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    echo "Cancelled."
    return 1
  fi
  return 0
}

install_caddy_if_needed() {
  if command -v caddy >/dev/null 2>&1; then
    return 0
  fi
  echo "Installing Caddy..."
  if command -v apt-get >/dev/null 2>&1; then
    run_priv apt-get update -qq
    if apt-cache show caddy >/dev/null 2>&1; then
      run_priv apt-get install -y caddy
    else
      run_priv apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | run_priv gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | run_priv tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
      run_priv apt-get update -qq
      run_priv apt-get install -y caddy
    fi
  elif command -v dnf >/dev/null 2>&1; then
    if ! run_priv dnf install -y caddy; then
      run_priv dnf install -y 'dnf-command(copr)'
      run_priv dnf copr enable -y @caddy/caddy
      run_priv dnf install -y caddy
    fi
  elif command -v yum >/dev/null 2>&1; then
    run_priv yum install -y yum-plugin-copr
    run_priv yum copr enable -y @caddy/caddy
    run_priv yum install -y caddy
  elif command -v pacman >/dev/null 2>&1; then
    run_priv pacman -Sy --noconfirm caddy
  elif command -v apk >/dev/null 2>&1; then
    run_priv apk add --no-cache caddy
  else
    echo "ERROR: Unsupported package manager. Please install Caddy manually: https://caddyserver.com/docs/install" >&2
    return 1
  fi
}

write_caddy_configs() {
  local domain="$1"
  local backend_port="$2"
  local tmp_main tmp_fcc

  run_priv mkdir -p /etc/caddy "$CADDY_CONF_DIR"

  local replace_main=0
  if ! run_priv test -f "$CADDY_MAIN"; then
    replace_main=1
  elif run_priv grep -q "Managed by Factorio Control Center" "$CADDY_MAIN" 2>/dev/null; then
    replace_main=1
  elif run_priv grep -q "/usr/share/caddy" "$CADDY_MAIN" 2>/dev/null && ! run_priv grep -q "reverse_proxy" "$CADDY_MAIN" 2>/dev/null; then
    # Stock Caddy welcome stub — replace so no placeholder page is served on bare IP
    replace_main=1
  fi

  if ((replace_main == 1)); then
    tmp_main="$(mktemp)"
    cat >"$tmp_main" <<'EOF'
# Managed by Factorio Control Center
import /etc/caddy/conf.d/*.caddy
EOF
    run_priv install -m 0644 "$tmp_main" "$CADDY_MAIN"
    rm -f "$tmp_main"
  elif ! run_priv grep -qF "import /etc/caddy/conf.d/*.caddy" "$CADDY_MAIN" 2>/dev/null; then
    run_priv cp -a "$CADDY_MAIN" "${CADDY_MAIN}.bak.fcc" 2>/dev/null || true
    printf '\n# Managed by Factorio Control Center\nimport /etc/caddy/conf.d/*.caddy\n' | run_priv tee -a "$CADDY_MAIN" >/dev/null
  fi

  tmp_fcc="$(mktemp)"
  cat >"$tmp_fcc" <<EOF
# Managed by Factorio Control Center
# Domain: ${domain}
${domain} {
    encode zstd gzip
    reverse_proxy 127.0.0.1:${backend_port} {
        header_up X-Real-IP {remote_host}
        flush_interval -1
    }
}
EOF
  run_priv install -m 0644 "$tmp_fcc" "$CADDY_FCC_CONF"
  rm -f "$tmp_fcc"
}

open_https_firewall_ports() {
  if command -v ufw >/dev/null 2>&1; then
    if run_priv ufw status 2>/dev/null | grep -qi "Status: active"; then
      run_priv ufw allow 80/tcp >/dev/null 2>&1 || true
      run_priv ufw allow 443/tcp >/dev/null 2>&1 || true
      run_priv ufw allow 443/udp >/dev/null 2>&1 || true
      echo "Opened ports 80/tcp, 443/tcp, and 443/udp in UFW."
    fi
  elif command -v firewall-cmd >/dev/null 2>&1; then
    if run_priv firewall-cmd --state >/dev/null 2>&1; then
      run_priv firewall-cmd --permanent --add-service=http >/dev/null 2>&1 || true
      run_priv firewall-cmd --permanent --add-service=https >/dev/null 2>&1 || true
      run_priv firewall-cmd --permanent --add-port=443/udp >/dev/null 2>&1 || true
      run_priv firewall-cmd --reload >/dev/null 2>&1 || true
      echo "Opened HTTP/HTTPS ports in firewalld."
    fi
  fi
}

restart_fcc_if_running() {
  if ! is_root && [[ -f "$USER_UNIT" ]] && systemctl_user is-active "$SERVICE_NAME" >/dev/null 2>&1; then
    echo "Restarting Factorio Control Center user service to apply network bind..."
    systemctl_user restart "$SERVICE_NAME"
  elif [[ -f "$SYSTEM_UNIT" ]] && run_priv systemctl is-active "$SERVICE_NAME" >/dev/null 2>&1; then
    echo "Restarting Factorio Control Center system service to apply network bind..."
    systemctl_system restart "$SERVICE_NAME"
  fi
}

setup_https() {
  local input_domain="${1:-}"
  if [[ -z "$input_domain" ]]; then
    local cur
    cur="$(get_current_domain)"
    if [[ -n "$cur" ]]; then
      read -r -p "Enter domain for HTTPS (current: ${cur}): " input_domain
    else
      read -r -p "Enter domain for HTTPS (e.g. panel.example.com): " input_domain
    fi
  fi

  local domain
  domain="$(normalize_domain "$input_domain")"
  if [[ -z "$domain" ]]; then
    echo "No domain entered. Cancelled."
    return 1
  fi
  if ! is_valid_domain "$domain"; then
    echo "ERROR: '${domain}' is not a valid domain name (IP addresses cannot obtain Let's Encrypt certificates)."
    return 1
  fi

  local backend_port
  backend_port="$(read_fcc_port)"

  check_ports_80_443 "$backend_port" || return 1
  check_domain_dns "$domain" || return 1

  if ((backend_port == 80 || backend_port == 443)); then
    echo "Switching internal panel port from ${backend_port} to 8080 so Caddy can bind 80/443..."
    set_env_var "PORT" "8080"
    backend_port="8080"
  fi

  install_caddy_if_needed
  write_caddy_configs "$domain" "$backend_port"

  if command -v caddy >/dev/null 2>&1; then
    run_priv caddy validate --config "$CADDY_MAIN" --adapter caddyfile >/dev/null 2>&1 || true
  fi

  set_env_var "HOST" "127.0.0.1"
  set_env_var "PORT" "$backend_port"
  set_env_var "PUBLIC_URL" "https://${domain}"
  set_env_var "PUBLIC_HOST" "$domain"
  set_env_var "PUBLIC_PORT" "443"
  set_env_var "TLS_ENABLED" ""

  open_https_firewall_ports

  run_priv systemctl enable --now caddy
  if ! run_priv systemctl reload caddy 2>/dev/null; then
    run_priv systemctl restart caddy
  fi

  restart_fcc_if_running

  echo
  echo "HTTPS enabled via Caddy!"
  echo "  Public URL:    https://${domain}/"
  echo "  Internal bind: 127.0.0.1:${backend_port}"
  echo
}

disable_https() {
  local cur
  cur="$(get_current_domain)"
  if [[ -z "$cur" ]] && ! run_priv test -f "$CADDY_FCC_CONF" 2>/dev/null; then
    echo "Caddy HTTPS is not currently configured for Factorio Control Center."
    return 0
  fi

  read -r -p "Disable Caddy HTTPS${cur:+ for ${cur}} and expose panel directly on 0.0.0.0? [y/N]: " confirm
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    echo "Cancelled."
    return 0
  fi

  run_priv rm -f "$CADDY_FCC_CONF"
  set_env_var "HOST" ""
  if [[ "$(read_fcc_port)" == "8080" ]]; then
    set_env_var "PORT" ""
  fi

  if command -v systemctl >/dev/null 2>&1 && run_priv systemctl is-active caddy >/dev/null 2>&1; then
    local remaining=""
    remaining="$(run_priv find "$CADDY_CONF_DIR" -maxdepth 1 -name '*.caddy' 2>/dev/null || true)"
    if [[ -z "$remaining" ]] && run_priv grep -q "Managed by Factorio Control Center" "$CADDY_MAIN" 2>/dev/null && [[ "$(run_priv wc -l <"$CADDY_MAIN" 2>/dev/null || echo 10)" -le 4 ]]; then
      run_priv systemctl disable --now caddy >/dev/null 2>&1 || true
      echo "Stopped Caddy service (no other sites configured)."
    else
      run_priv systemctl reload caddy >/dev/null 2>&1 || run_priv systemctl restart caddy >/dev/null 2>&1 || true
      echo "Reloaded Caddy service."
    fi
  fi

  restart_fcc_if_running

  local backend_port
  backend_port="$(read_fcc_port)"
  echo "HTTPS disabled. Panel listens on http://0.0.0.0:${backend_port}/"
}

parse_public_endpoint() {
  local raw="${1:-}"
  raw="$(printf '%s' "$raw" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')"
  [[ -z "$raw" ]] && return 1

  local scheme="https"
  local rest="$raw"
  if [[ "$rest" =~ ^https:// ]]; then
    scheme="https"
    rest="${rest#https://}"
  elif [[ "$rest" =~ ^http:// ]]; then
    scheme="http"
    rest="${rest#http://}"
  fi
  rest="${rest%%/*}"

  local host="$rest"
  local port=""
  if [[ "$rest" == *:* ]]; then
    host="${rest%%:*}"
    port="${rest##*:}"
  fi
  host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
  if [[ -z "$host" ]] || [[ "$host" =~ [[:space:]] ]]; then
    return 1
  fi
  if [[ -z "$port" ]]; then
    if [[ "$scheme" == "https" ]]; then port="443"; else port="80"; fi
  elif ! [[ "$port" =~ ^[0-9]+$ ]] || ((port < 1 || port > 65535)); then
    return 1
  fi

  local display_url="${scheme}://${host}/"
  if ! { [[ "$scheme" == "https" && "$port" == "443" ]] || [[ "$scheme" == "http" && "$port" == "80" ]]; }; then
    display_url="${scheme}://${host}:${port}/"
  fi
  printf '%s|%s|%s|%s' "$scheme" "$host" "$port" "$display_url"
}

find_available_backend_port() {
  local start_port="${1:-8080}"
  if ! [[ "$start_port" =~ ^[0-9]+$ ]] || ((start_port < 1 || start_port > 65535 || start_port == 80 || start_port == 443)); then
    start_port=8080
  fi

  local candidate busy
  for ((candidate = start_port; candidate <= start_port + 50 && candidate <= 65535; candidate++)); do
    ((candidate == 80 || candidate == 443)) && continue
    busy=""
    if command -v ss >/dev/null 2>&1; then
      busy="$(ss -H -tlnp "sport = :${candidate}" 2>/dev/null | grep -v '"node"' || true)"
    elif command -v lsof >/dev/null 2>&1; then
      busy="$(lsof -nP -iTCP:"${candidate}" -sTCP:LISTEN 2>/dev/null | tail -n +2 | grep -v '^node[[:space:]]' || true)"
    fi
    if [[ -z "$busy" ]]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  printf '%s' "$start_port"
}

print_external_proxy_snippets() {
  local host="$1"
  local backend_port="$2"
  local target="${3:-all}"

  if [[ "$target" == "all" || "$target" == "caddy" ]]; then
    cat <<EOF

--- Caddy (Caddyfile) ---
${host} {
    encode zstd gzip
    reverse_proxy 127.0.0.1:${backend_port} {
        header_up X-Real-IP {remote_host}
        flush_interval -1
    }
}
EOF
  fi

  if [[ "$target" == "all" || "$target" == "nginx" ]]; then
    cat <<EOF

--- Nginx ---
server {
    listen 443 ssl http2;
    server_name ${host};

    # ssl_certificate     /path/to/fullchain.pem;
    # ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 512M;

    location / {
        proxy_pass http://127.0.0.1:${backend_port};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        # WebSocket (Socket.IO)
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_buffering off;
    }
}
EOF
  fi

  if [[ "$target" == "all" || "$target" == "traefik" ]]; then
    cat <<EOF

--- Traefik (dynamic YAML) ---
http:
  routers:
    fcc:
      rule: "Host(\`${host}\`)"
      entryPoints:
        - websecure
      tls:
        certResolver: letsencrypt
      service: fcc
  services:
    fcc:
      loadBalancer:
        servers:
          - url: "http://127.0.0.1:${backend_port}"
EOF
  fi

  cat <<EOF

Notes:
  - WebSocket (Socket.IO): keep Upgrade/Connection enabled (automatic in Caddy & Traefik; explicit in Nginx).
  - Factorio game port: UDP 34197 (or your instance game port) bypasses HTTP reverse proxies - forward UDP directly on your router/firewall.

EOF
}

setup_external_proxy() {
  local input_domain=""
  local input_port=""
  local proxy_type="all"
  local quiet=0
  local non_interactive=0

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --domain)
        input_domain="${2:-}"
        shift 2
        ;;
      --port)
        input_port="${2:-}"
        shift 2
        ;;
      --proxy)
        proxy_type="${2:-all}"
        shift 2
        ;;
      --yes|-y|--force)
        non_interactive=1
        shift
        ;;
      --quiet|-q)
        quiet=1
        non_interactive=1
        shift
        ;;
      -*)
        echo "ERROR: Unknown option: $1" >&2
        return 1
        ;;
      *)
        if [[ -z "$input_domain" ]]; then
          input_domain="$1"
        fi
        shift
        ;;
    esac
  done

  case "$proxy_type" in
    all|caddy|nginx|traefik) ;;
    *)
      echo "ERROR: Invalid --proxy value '${proxy_type}' (expected: all, caddy, nginx, traefik)." >&2
      return 1
      ;;
  esac

  if [[ -z "$input_domain" ]]; then
    if ((non_interactive == 1)); then
      echo "ERROR: Public domain or URL is required in non-interactive mode." >&2
      return 1
    fi
    read -r -p "Enter public domain or URL (e.g. https://panel.example.com): " input_domain
  fi

  local parsed
  if ! parsed="$(parse_public_endpoint "$input_domain")"; then
    echo "ERROR: '${input_domain}' is not a valid domain or HTTP(S) URL." >&2
    return 1
  fi

  local scheme host public_port display_url
  IFS='|' read -r scheme host public_port display_url <<<"$parsed"

  local selected_port=""
  if [[ -n "$input_port" ]]; then
    if ! [[ "$input_port" =~ ^[0-9]+$ ]] || ((input_port < 1 || input_port > 65535)); then
      echo "ERROR: Invalid local port '${input_port}' (must be 1..65535)." >&2
      return 1
    fi
    selected_port="$input_port"
  else
    selected_port="$(find_available_backend_port "$(read_fcc_port)")"
  fi

  set_env_var "HOST" "127.0.0.1"
  set_env_var "PORT" "$selected_port"
  set_env_var "PUBLIC_URL" "${display_url%/}"
  set_env_var "PUBLIC_HOST" "$host"
  set_env_var "PUBLIC_PORT" "$public_port"
  set_env_var "TLS_ENABLED" ""

  restart_fcc_if_running

  if ((quiet == 0)); then
    echo
    echo "External reverse proxy mode configured!"
    echo "  Public URL:    ${display_url}"
    echo "  Internal bind: 127.0.0.1:${selected_port}"
    print_external_proxy_snippets "$host" "$selected_port" "$proxy_type"
  fi
}

show_status() {
  local cur backend_port
  cur="$(get_current_domain)"
  backend_port="$(read_fcc_port)"
  echo
  if [[ -n "$cur" ]]; then
    echo "FCC HTTPS domain: https://${cur}/ -> 127.0.0.1:${backend_port}"
  else
    echo "FCC HTTPS domain: not configured (direct HTTP on port ${backend_port})"
  fi
  echo
  if command -v caddy >/dev/null 2>&1; then
    run_priv systemctl status caddy --no-pager || true
  else
    echo "Caddy package is not installed."
  fi
}

interactive_menu() {
  while true; do
    local cur backend_port
    cur="$(get_current_domain)"
    backend_port="$(read_fcc_port)"
    clear
    echo
    echo " Factorio Control Center - HTTPS / Domain (Caddy)"
    echo " ------------------------------------------------"
    if [[ -n "$cur" ]]; then
      echo " Status: Enabled -> https://${cur}/ (local 127.0.0.1:${backend_port})"
    else
      echo " Status: Disabled (HTTP port ${backend_port})"
    fi
    echo
    echo "  1. Enable / Change domain (managed Caddy + Let's Encrypt)"
    echo "  2. External reverse proxy (Caddy / Nginx / Traefik)"
    echo "  3. Disable managed Caddy HTTPS (revert to direct HTTP)"
    echo "  4. Caddy service & certificate status"
    echo "  5. Back"
    echo
    read -r -p "Choose [1-5]: " choice
    case "$choice" in
      1)
        echo
        setup_https "" || true
        read -r -p "Press Enter..."
        ;;
      2)
        echo
        setup_external_proxy || true
        read -r -p "Press Enter..."
        ;;
      3)
        echo
        disable_https || true
        read -r -p "Press Enter..."
        ;;
      4)
        show_status
        echo
        read -r -p "Press Enter..."
        ;;
      5) return 0 ;;
      *) ;;
    esac
  done
}

ACTION="${1:-menu}"
shift || true
case "$ACTION" in
  menu) interactive_menu ;;
  setup) setup_https "${1:-}" ;;
  external-proxy) setup_external_proxy "$@" ;;
  disable) disable_https ;;
  status) show_status ;;
  current-domain) get_current_domain ;;
  help|--help|-h)
    echo "Usage: $0 {menu|setup [domain]|external-proxy [domain] [--port <port>] [--proxy all|caddy|nginx|traefik] [--yes] [--quiet]|disable|status|current-domain}"
    ;;
  *)
    echo "Usage: $0 {menu|setup [domain]|external-proxy [domain] [--port <port>] [--proxy all|caddy|nginx|traefik]|disable|status|current-domain}" >&2
    exit 1
    ;;
esac
