#!/usr/bin/env bash
# Apply a release archive over the current install (keeps data/, logs/, caddy/, .env).
set -euo pipefail

RELEASE_URL="https://github.com/LouisFahrenheit/Factorio-Control-Center/releases/latest/download/factorio-control-center-linux.tar.gz"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FCC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=linux-systemd.sh
source "$SCRIPT_DIR/linux-systemd.sh"
SERVICE_NAME="factorio-control-center"
USER_UNIT="$HOME/.config/systemd/user/${SERVICE_NAME}.service"
SYSTEM_UNIT="/etc/systemd/system/${SERVICE_NAME}.service"

OPT_YES=0
OPT_QUIET=0
OPT_NO_START=0
OPT_DELETE_ARCHIVE=0
OPT_RESTART_STANDALONE=0
OPT_ARCHIVE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --yes|-y|--force)
      OPT_YES=1
      shift
      ;;
    --quiet|-q)
      OPT_QUIET=1
      OPT_YES=1
      shift
      ;;
    --no-start)
      OPT_NO_START=1
      shift
      ;;
    --delete-archive)
      OPT_DELETE_ARCHIVE=1
      shift
      ;;
    --restart-standalone)
      OPT_RESTART_STANDALONE=1
      shift
      ;;
    --archive)
      if [[ -z "${2:-}" ]]; then
        echo "ERROR: Missing value for --archive." >&2
        exit 1
      fi
      OPT_ARCHIVE="$2"
      shift 2
      ;;
    --help|-h)
      echo "Usage: $0 [--yes] [--quiet] [--archive <path>] [--no-start]"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

CURRENT_VER="$(node "$SCRIPT_DIR/read-app-version.mjs" 2>/dev/null || echo '?')"

if ((OPT_QUIET == 0)); then
  echo
  echo "Factorio Control Center - update"
  echo "Current version: $CURRENT_VER"
  echo
  echo "WARNING: The panel will be stopped. data/ and .env are kept."
  echo "         Back up data/ and .env before continuing."
  echo
fi

ARCHIVE=""
ARCHIVE_SOURCE=""
UPDATE_PLAN=""

find_local_archive() {
  local dir candidate
  for dir in "$FCC_DIR" "$(dirname "$FCC_DIR")"; do
    candidate="$dir/factorio-control-center-linux.tar.gz"
    if [[ -f "$candidate" ]]; then
      ARCHIVE="$candidate"
      ARCHIVE_SOURCE="local"
      UPDATE_PLAN="Local archive"
      return 0
    fi
    shopt -s nullglob
    local files=("$dir"/factorio-control-center-*-linux.tar.gz)
    shopt -u nullglob
    if ((${#files[@]})); then
      ARCHIVE="$(ls -1t "${files[@]}" 2>/dev/null | head -n1)"
      ARCHIVE_SOURCE="local"
      UPDATE_PLAN="Local archive (legacy name)"
      return 0
    fi
  done
  return 1
}

if [[ -n "$OPT_ARCHIVE" ]]; then
  if [[ ! -f "$OPT_ARCHIVE" ]]; then
    echo "ERROR: Archive not found: $OPT_ARCHIVE" >&2
    exit 1
  fi
  ARCHIVE="$OPT_ARCHIVE"
  ARCHIVE_SOURCE="local"
  UPDATE_PLAN="Specified archive"
elif find_local_archive; then
  :
else
  UPDATE_PLAN="GitHub download"
  ARCHIVE_SOURCE="download"
  ARCHIVE="$RELEASE_URL"
fi

if ((OPT_QUIET == 0)); then
  echo "Update source: $UPDATE_PLAN"
  echo "  $ARCHIVE"
  echo
fi
if ((OPT_YES == 0)); then
  read -r -p "Start update? [y/N]: " CONFIRM
  if [[ ! "$CONFIRM" =~ ^[Yy]$ ]]; then
    echo "Update cancelled."
    exit 0
  fi
  echo
fi

DOWNLOADED=0
STAGING="$(mktemp -d)"
BACKUP_DIR="$FCC_DIR/.fcc-update-backup.old"
ROLLBACK_ACTIVE=0
BACKED_UP_NAMES=()
COPIED_NAMES=()

rollback_update() {
  if [[ "${ROLLBACK_ACTIVE:-0}" != "1" ]]; then
    return 0
  fi
  echo "ERROR: Update failed. Rolling back to previous version..." >&2
  local name
  for name in "${COPIED_NAMES[@]}"; do
    rm -rf "$FCC_DIR/$name" 2>/dev/null || true
  done
  for name in "${BACKED_UP_NAMES[@]}"; do
    if [[ -e "$BACKUP_DIR/$name" || -L "$BACKUP_DIR/$name" ]]; then
      mv "$BACKUP_DIR/$name" "$FCC_DIR/$name" 2>/dev/null || true
    fi
  done
  rm -rf "$BACKUP_DIR" 2>/dev/null || true
  ROLLBACK_ACTIVE=0
  echo "Rollback complete. Previous files restored." >&2
}

cleanup() {
  local rc=$?
  if [[ "$rc" -ne 0 && "${ROLLBACK_ACTIVE:-0}" == "1" ]]; then
    rollback_update
  fi
  rm -rf "$STAGING"
  if [[ ( "$DOWNLOADED" == "1" || "$OPT_DELETE_ARCHIVE" == "1" ) && -n "${ARCHIVE:-}" ]]; then
    rm -f "$ARCHIVE"
  fi
}
trap cleanup EXIT

if [[ "$ARCHIVE_SOURCE" == "download" ]]; then
  ARCHIVE="$(mktemp -t fcc-update-download.XXXXXX.tar.gz)"
  DOWNLOADED=1
  if ! node "$SCRIPT_DIR/verify-release-archive.mjs" --download "factorio-control-center-linux.tar.gz" "$ARCHIVE"; then
    echo "Put factorio-control-center-linux.tar.gz next to the panel folder and retry."
    exit 1
  fi
else
  node "$SCRIPT_DIR/verify-release-archive.mjs" --local "$ARCHIVE"
fi

echo "Using archive:"
echo "  $ARCHIVE"
echo

echo "Extracting..."
case "$ARCHIVE" in
  *.tar.gz|*.tgz) tar -xzf "$ARCHIVE" -C "$STAGING" ;;
  *.zip)
    if command -v unzip >/dev/null 2>&1; then
      unzip -q "$ARCHIVE" -d "$STAGING"
    else
      tar -xf "$ARCHIVE" -C "$STAGING"
    fi
    ;;
  *) echo "ERROR: Unsupported archive type."; exit 1 ;;
esac

SRC=""
if [[ -f "$STAGING/dist/main.js" ]]; then
  SRC="$STAGING"
else
  for d in "$STAGING"/*; do
    if [[ -f "$d/dist/main.js" ]]; then
      SRC="$d"
      break
    fi
  done
fi

if [[ -z "$SRC" || ! -f "$SRC/dist/main.js" ]]; then
  echo "ERROR: Invalid release archive (dist/main.js not found)."
  exit 1
fi

bash "$SCRIPT_DIR/stop-panel.sh" || true

echo "Updating $FCC_DIR ..."
if [[ -f "$FCC_DIR/data/db/fcc_database.sqlite" ]]; then
  mkdir -p "$FCC_DIR/data/db/snapshots"
  SNAPSHOT_TS="$(date +%Y%m%d_%H%M%S)"
  cp -f "$FCC_DIR/data/db/fcc_database.sqlite" "$FCC_DIR/data/db/snapshots/fcc_database_pre_update_${SNAPSHOT_TS}.sqlite" 2>/dev/null || true
  echo "  Created safety snapshot: fcc_database_pre_update_${SNAPSHOT_TS}.sqlite"
fi
rm -rf "$BACKUP_DIR"
mkdir -p "$BACKUP_DIR"
ROLLBACK_ACTIVE=1

shopt -s dotglob nullglob
# Phase 1: move existing targets to .old so failed copies or npm ci can roll back cleanly.
for item in "$SRC"/*; do
  name="$(basename "$item")"
  case "$name" in
    data|logs|caddy|.env|.fcc-update-backup.old) continue ;;
  esac
  if [[ -e "$FCC_DIR/$name" || -L "$FCC_DIR/$name" ]]; then
    mv "$FCC_DIR/$name" "$BACKUP_DIR/$name"
    BACKED_UP_NAMES+=("$name")
  fi
done
if [[ ! -e "$SRC/node_modules" && ( -e "$FCC_DIR/node_modules" || -L "$FCC_DIR/node_modules" ) ]]; then
  mv "$FCC_DIR/node_modules" "$BACKUP_DIR/node_modules"
  BACKED_UP_NAMES+=("node_modules")
fi

# Phase 2: copy new files from staging.
for item in "$SRC"/*; do
  name="$(basename "$item")"
  case "$name" in
    data|logs|caddy|.env|.fcc-update-backup.old) continue ;;
  esac
  COPIED_NAMES+=("$name")
  cp -a "$item" "$FCC_DIR/$name"
done
shopt -u dotglob nullglob

ensure_linux_executables "$FCC_DIR"
ensure_fcc_cli_command "$FCC_DIR" 1
ensure_build_tools

echo "Installing dependencies..."
if [[ ! -e "$SRC/node_modules" ]]; then
  COPIED_NAMES+=("node_modules")
fi
(cd "$FCC_DIR" && npm ci --omit=dev)

ROLLBACK_ACTIVE=0
rm -rf "$BACKUP_DIR"

NEW_VER="$(node "$SCRIPT_DIR/read-app-version.mjs" 2>/dev/null || echo '?')"

echo
echo "Update complete: $CURRENT_VER -> $NEW_VER"

if ((OPT_NO_START == 1)); then
  if ((OPT_QUIET == 0)); then
    echo "Skipping service start (--no-start)."
  fi
elif [[ -f "$USER_UNIT" ]] && ! is_root; then
  echo "Starting user service..."
  systemctl_user start "$SERVICE_NAME" || {
    echo "Service start failed. Try 'fcc' (or ./Start.sh) -> 5. Start service or 1. Start panel."
    exit 0
  }
elif [[ -f "$SYSTEM_UNIT" ]]; then
  echo "Starting system service..."
  systemctl_system start "$SERVICE_NAME" || {
    echo "Service start failed. Try 'fcc' (or ./Start.sh) -> 5. Start service or 1. Start panel."
    exit 0
  }
elif ((OPT_RESTART_STANDALONE == 1)); then
  echo "Starting standalone panel process..."
  (
    cd "$FCC_DIR"
    export FCC_ROOT_DIR="$FCC_DIR"
    export NODE_ENV="${NODE_ENV:-production}"
    nohup node dist/main.js >/dev/null 2>&1 &
  )
else
  echo "You can start the panel with 'fcc' (or ./Start.sh) -> 1. Start panel."
fi
