#!/usr/bin/env bash
set -e

echo "================================================="
echo " Factorio Control Center Installer               "
echo "================================================="
echo

# Require root/sudo for /opt
if [ "$EUID" -ne 0 ]; then
  echo "Please run this script with sudo or as root."
  exit 1
fi

NODE_NEED_INSTALL=0
if ! command -v node >/dev/null 2>&1; then
  NODE_NEED_INSTALL=1
else
  NODE_VERSION=$(node -v 2>/dev/null | sed 's/v//' | cut -d. -f1)
  if [ -z "$NODE_VERSION" ] || [ "$NODE_VERSION" -lt 24 ]; then
    NODE_NEED_INSTALL=1
  fi
fi

if [ "$NODE_NEED_INSTALL" -eq 1 ]; then
  echo "Node.js is missing or version is less than 24. Installing Node.js 24..."
  if command -v apt-get >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
    apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_24.x | bash -
    dnf install -y nodejs
  elif command -v yum >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_24.x | bash -
    yum install -y nodejs
  else
    echo "ERROR: Unsupported package manager. Please install Node.js 24 manually."
    exit 1
  fi
fi

# Ensure C++ build tools are available for native modules (better-sqlite3)
if ! command -v make >/dev/null 2>&1 || ! command -v g++ >/dev/null 2>&1; then
  echo "Installing C/C++ build tools for native dependencies..."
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
fi
echo
echo "================================================="
echo " Configure Web Panel Port"
echo "================================================="
echo "Note: Privileged ports (<1024, e.g. 80) require running the panel as root."
read -r -p "Choose port for web panel [1-65535] (default 8080): " PANEL_PORT
PANEL_PORT=${PANEL_PORT:-8080}
if ! [[ "$PANEL_PORT" =~ ^[0-9]+$ ]] || [ "$PANEL_PORT" -lt 1 ] || [ "$PANEL_PORT" -gt 65535 ]; then
  echo "Invalid port. Using default 8080."
  PANEL_PORT=8080
fi
echo "Using port: $PANEL_PORT"
echo "================================================="
echo

REPO_SLUG="LouisFahrenheit/Factorio-Control-Center"
ARCHIVE_NAME="factorio-control-center-linux.tar.gz"
LATEST_URL="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO_SLUG}/releases/latest" 2>/dev/null || true)"
RELEASE_TAG="${LATEST_URL##*/}"
if [[ "$LATEST_URL" == *"/releases/tag/"* && -n "$RELEASE_TAG" ]]; then
  RELEASE_BASE="https://github.com/${REPO_SLUG}/releases/download/${RELEASE_TAG}"
  RELEASE_API="https://api.github.com/repos/${REPO_SLUG}/releases/tags/${RELEASE_TAG}"
else
  RELEASE_BASE="https://github.com/${REPO_SLUG}/releases/latest/download"
  RELEASE_API="https://api.github.com/repos/${REPO_SLUG}/releases/latest"
fi
TMP_ARCHIVE="$(mktemp /tmp/fcc.XXXXXX.tar.gz)"
cleanup() {
  rm -f "${TMP_ARCHIVE:-}"
}
trap cleanup EXIT

echo "1. Downloading latest release..."
curl -fsSL -o "$TMP_ARCHIVE" "${RELEASE_BASE}/${ARCHIVE_NAME}"

echo "2. Verifying SHA-256 checksum..."
EXPECTED_SHA256="$(curl -fsSL "${RELEASE_BASE}/${ARCHIVE_NAME}.sha256" 2>/dev/null | awk '{print $1}' | tr '[:upper:]' '[:lower:]' || true)"
if ! [[ "$EXPECTED_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  EXPECTED_SHA256="$(curl -fsSL "$RELEASE_API" 2>/dev/null | node -e '
    try {
      const rel = JSON.parse(require("fs").readFileSync(0, "utf8"));
      const asset = (rel.assets || []).find((a) => a && a.name === process.argv[1]);
      const m = String((asset && asset.digest) || "").match(/^sha256:([0-9a-fA-F]{64})$/);
      if (m) process.stdout.write(m[1].toLowerCase());
    } catch {}
  ' "$ARCHIVE_NAME" || true)"
fi

if ! [[ "$EXPECTED_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "ERROR: Could not retrieve expected SHA-256 checksum for ${ARCHIVE_NAME}."
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA256="$(sha256sum "$TMP_ARCHIVE" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA256="$(shasum -a 256 "$TMP_ARCHIVE" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
else
  ACTUAL_SHA256="$(node -e 'const fs=require("fs"),crypto=require("crypto");process.stdout.write(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"));' "$TMP_ARCHIVE")"
fi

if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
  echo "ERROR: SHA-256 checksum verification failed!"
  echo "  Expected: $EXPECTED_SHA256"
  echo "  Actual:   $ACTUAL_SHA256"
  exit 1
fi
echo "Checksum verified: $ACTUAL_SHA256"

echo "3. Extracting to /opt..."
tar -xzf "$TMP_ARCHIVE" -C /opt
rm -f "$TMP_ARCHIVE"

# Set up .env file
if [ ! -f /opt/factorio-control-center/.env ]; then
  if [ -f /opt/factorio-control-center/.env.example ]; then
    cp /opt/factorio-control-center/.env.example /opt/factorio-control-center/.env
  else
    touch /opt/factorio-control-center/.env
  fi
fi

# Set PORT in .env
sed -i "s/^PORT=.*/PORT=${PANEL_PORT}/" /opt/factorio-control-center/.env
# Handle case if PORT= is commented out or missing
if ! grep -q "^PORT=" /opt/factorio-control-center/.env; then
  if grep -q "^# PORT=" /opt/factorio-control-center/.env; then
    sed -i "s/^# PORT=.*/PORT=${PANEL_PORT}/" /opt/factorio-control-center/.env
  else
    echo "PORT=${PANEL_PORT}" >> /opt/factorio-control-center/.env
  fi
fi

echo
echo "Who will manage the firewall (opening ports for game servers)?"
echo "  1) Factorio Control Center. Panel will run as root."
echo "  2) I will open ports manually. Panel will run as a normal user."
read -r -p "Select option [1-2] (default 1): " FIREWALL_CHOICE

echo
echo "4. Ready! Starting Factorio Control Center..."
cd /opt/factorio-control-center

if [ "$FIREWALL_CHOICE" = "2" ]; then
  if [ -n "$SUDO_USER" ]; then
    echo "Configuring permissions for user $SUDO_USER..."
    chown -R "$SUDO_USER:$SUDO_USER" /opt/factorio-control-center
    sudo -u "$SUDO_USER" bash ./Start.sh
  else
    bash ./Start.sh
  fi
else
  bash ./Start.sh
fi
