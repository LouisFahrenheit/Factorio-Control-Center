#!/usr/bin/env bash
set -e

echo "================================================="
echo " Factorio Control Center - Docker Installer      "
echo "================================================="
echo

# Require root/sudo for /opt and installing Docker
if [ "$EUID" -ne 0 ]; then
  echo "Please run this script with sudo or as root."
  exit 1
fi

# Install Docker if missing or daemon not running
if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "Docker not found or not running. Installing..."

  apt-get update -y
  apt-get install -y ca-certificates curl gnupg

  # Add Docker's official GPG key
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/$(. /etc/os-release && echo "$ID")/gpg | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg

  # Add Docker's official apt repository
  echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/$(. /etc/os-release && echo "$ID") \
    $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | tee /etc/apt/sources.list.d/docker.list > /dev/null

  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin

  systemctl enable docker
  systemctl start docker

  echo "Docker installed successfully."
fi

# Verify docker compose plugin is available
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose plugin not found. Installing..."
  apt-get update -y
  if ! apt-get install -y docker-compose-plugin; then
    echo "Downloading standalone docker-compose binary..."
    mkdir -p /usr/local/lib/docker/cli-plugins
    curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/lib/docker/cli-plugins/docker-compose
    chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
    ln -sf /usr/local/lib/docker/cli-plugins/docker-compose /usr/local/bin/docker-compose
  fi
fi

echo "Configure web panel port..."
read -r -p "Choose port for web panel [1-65535] (default 8080): " PANEL_PORT
PANEL_PORT=${PANEL_PORT:-8080}
if ! [[ "$PANEL_PORT" =~ ^[0-9]+$ ]] || [ "$PANEL_PORT" -lt 1 ] || [ "$PANEL_PORT" -gt 65535 ]; then
  echo "Invalid port. Using default 8080."
  PANEL_PORT=8080
fi
echo

echo "================================================="
echo " Optional: Automatic HTTPS (Caddy + Let's Encrypt)"
echo "================================================="
read -r -p "Enter domain pointing to this server (or press Enter to skip and use HTTP): " PANEL_DOMAIN
PANEL_DOMAIN="$(printf '%s' "${PANEL_DOMAIN:-}" | tr '[:upper:]' '[:lower:]' | sed -E 's|^[[:space:]]+||; s|[[:space:]]+$||; s|^https?://||; s|/.*$||; s|:.*$||')"
USE_CADDY=0

if [[ -n "$PANEL_DOMAIN" ]]; then
  if ! [[ "$PANEL_DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; then
    echo "WARNING: '${PANEL_DOMAIN}' is not a valid domain name. Falling back to HTTP on port ${PANEL_PORT}."
  else
    PORT_CONFLICT=""
    if command -v ss >/dev/null 2>&1; then
      PORT_CONFLICT="$(ss -H -tlnp '( sport = :80 or sport = :443 )' 2>/dev/null || true)"
    fi
    if [[ -n "$PORT_CONFLICT" ]] && ! docker ps --format '{{.Names}}' 2>/dev/null | grep -qx 'fcc-caddy'; then
      OFFENDER="$(printf '%s' "$PORT_CONFLICT" | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | sort -u | paste -sd, -)"
      echo "WARNING: Ports 80/443 are already in use (${OFFENDER:-another service}). Skipping Caddy container."
    else
      if [[ "$PANEL_PORT" == "80" || "$PANEL_PORT" == "443" ]]; then
        PANEL_PORT=8080
      fi
      SERVER_IPV4="$(curl -fsSL -4 --connect-timeout 4 https://api.ipify.org 2>/dev/null || curl -fsSL -4 --connect-timeout 4 https://ifconfig.me 2>/dev/null || true)"
      DOMAIN_IPV4="$(getent ahostsv4 "$PANEL_DOMAIN" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
      USE_CADDY=1
      if [[ -n "$SERVER_IPV4" && "$DOMAIN_IPV4" != "$SERVER_IPV4" ]]; then
        CF_MATCH=0
        if [[ -n "$DOMAIN_IPV4" ]] && command -v python3 >/dev/null 2>&1; then
          CF_RANGES="$(curl -fsSL --connect-timeout 4 https://www.cloudflare.com/ips-v4 2>/dev/null || true)"
          if [[ -n "$CF_RANGES" ]] && python3 -c '
import ipaddress, sys
ip = ipaddress.ip_address(sys.argv[1])
sys.exit(0 if any(ip in ipaddress.ip_network(line.strip()) for line in sys.stdin if line.strip()) else 1)
' "$DOMAIN_IPV4" <<<"$CF_RANGES" 2>/dev/null; then
            CF_MATCH=1
            echo "DNS verified: ${PANEL_DOMAIN} is proxied through Cloudflare (${DOMAIN_IPV4})."
          fi
        fi
        if [[ "$CF_MATCH" -eq 0 ]]; then
          echo "WARNING: ${PANEL_DOMAIN} resolves to '${DOMAIN_IPV4:-<none>}' (server IP: ${SERVER_IPV4})."
          read -r -p "Continue with Caddy HTTPS anyway? [y/N]: " DNS_CONFIRM
          if [[ ! "$DNS_CONFIRM" =~ ^[Yy]$ ]]; then
            USE_CADDY=0
          fi
        fi
      fi
    fi
  fi
fi
echo

echo "1. Downloading docker-compose.yml to /opt/factorio-control-center..."
mkdir -p /opt/factorio-control-center
cd /opt/factorio-control-center
COMPOSE_RAW_URL="https://raw.githubusercontent.com/LouisFahrenheit/Factorio-Control-Center/main/docker-compose.yml"
COMPOSE_MIRROR_URL="https://cdn.jsdelivr.net/gh/LouisFahrenheit/Factorio-Control-Center@main/docker-compose.yml"
# shortcut: jsDelivr @main branch cache refreshes up to 12-24h after commits, switch to versioned tags if docker-compose schema changes per release
if ! curl -fL --connect-timeout 8 --max-time 25 --retry 2 --retry-delay 2 -o docker-compose.yml "$COMPOSE_RAW_URL" || ! grep -q '^services:' docker-compose.yml 2>/dev/null; then
  echo "WARNING: raw.githubusercontent.com is unreachable. Falling back to jsDelivr mirror..."
  curl -fL --connect-timeout 10 --max-time 30 --retry 3 --retry-delay 2 -o docker-compose.yml "$COMPOSE_MIRROR_URL"
fi
if ! grep -q '^services:' docker-compose.yml 2>/dev/null; then
  echo "ERROR: Downloaded docker-compose.yml is invalid or empty."
  exit 1
fi

if [[ "$USE_CADDY" -eq 1 ]]; then
  sed -i "s/\"8080:8080\/tcp\"/\"127.0.0.1:${PANEL_PORT}:8080\/tcp\"/" docker-compose.yml
  cat > Caddyfile <<EOF
${PANEL_DOMAIN} {
    encode zstd gzip
    reverse_proxy factorio-control-center:8080 {
        header_up X-Real-IP {remote_host}
    }
}
EOF
  cat >> docker-compose.yml <<'EOF'

  fcc-caddy:
    image: caddy:2-alpine
    container_name: fcc-caddy
    restart: unless-stopped
    ports:
      - "80:80/tcp"
      - "443:443/tcp"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - fcc_caddy_data:/data
      - fcc_caddy_config:/config
    depends_on:
      - factorio-control-center

volumes:
  fcc_caddy_data:
  fcc_caddy_config:
EOF
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
    ufw allow 80/tcp >/dev/null 2>&1 || true
    ufw allow 443/tcp >/dev/null 2>&1 || true
    ufw allow 443/udp >/dev/null 2>&1 || true
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-service=http >/dev/null 2>&1 || true
    firewall-cmd --permanent --add-service=https >/dev/null 2>&1 || true
    firewall-cmd --permanent --add-port=443/udp >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null 2>&1 || true
  fi
else
  sed -i "s/8080:8080\/tcp/${PANEL_PORT}:8080\/tcp/" docker-compose.yml
fi

echo "2. Starting Docker container(s)..."
docker compose up -d

# Detect server IP
SERVER_IP=$(curl -sS --connect-timeout 2 https://api.ipify.org 2>/dev/null || true)
if [[ -z "$SERVER_IP" ]]; then
  SERVER_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
fi
if [[ -z "$SERVER_IP" ]]; then
  SERVER_IP="<YOUR_SERVER_IP>"
fi

echo
echo "================================================="
echo " Installation Complete!"
echo " The panel is now running in Docker."
if [[ "$USE_CADDY" -eq 1 ]]; then
  echo " Open https://${PANEL_DOMAIN}/ in your browser"
else
  echo " Open http://${SERVER_IP}:${PANEL_PORT}/ in your browser"
fi
echo " Complete the initial administrator setup in your browser."
echo "================================================="

