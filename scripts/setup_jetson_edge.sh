#!/usr/bin/env bash
# ==============================================================================
# IVLMF — Hardware-Safe Jetson Orin Nano Edge Setup & Deployment Script
# ==============================================================================
# Safely configures local PostgreSQL, isolated Python venv + ONNX Runtime
# (GPU/TensorRT when available on JetPack, CPU fallback), Alembic migrations,
# optional dataset seeding, systemd auto-start service, Caddy local HTTPS
# reverse proxy (required for Tablet PWA + Camera QR scanning over LAN), and
# optional offline Wi-Fi Access Point hotspot.
#
# SAFETY GUARANTEES:
#   - NEVER runs `apt upgrade` / `dist-upgrade` or alters JetPack/CUDA/kernel.
#   - Checks board thermal sensors and free disk space before starting.
#   - Wi-Fi AP hotspot creation is strictly opt-in (--setup-hotspot) so you
#     never drop an active SSH-over-Wi-Fi session by accident.
#
# Usage on Jetson:
#   chmod +x scripts/setup_jetson_edge.sh
#   ./scripts/setup_jetson_edge.sh [--seed] [--setup-hotspot --ssid IVLMF-Workshop --wifi-pass ValveEdge2026]
# ==============================================================================

set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="${APP_DIR}/apps/backend"
FRONTEND_DIST="${APP_DIR}/apps/frontend/dist"
WEB_ROOT="/var/www/ivlmf-pwa"

DB_NAME="${IVLMF_DB_NAME:-ivlmf}"
DB_USER="${IVLMF_DB_USER:-ivlmf}"
DB_PASS="${IVLMF_DB_PASS:-ivlmf_local_edge}"
BACKEND_PORT="${IVLMF_BACKEND_PORT:-8000}"

RUN_SEED=false
SETUP_HOTSPOT=false
HOTSPOT_SSID="IVLMF-Workshop"
HOTSPOT_PASS="ValveEdge2026"
HOTSPOT_IFACE=""
JETSON_CUDA_INDEX="${JETSON_PIP_INDEX:-https://pypi.jetson-ai-lab.io/jp6/cu126}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --seed)
      RUN_SEED=true
      shift
      ;;
    --setup-hotspot)
      SETUP_HOTSPOT=true
      shift
      ;;
    --ssid)
      HOTSPOT_SSID="$2"
      shift 2
      ;;
    --wifi-pass)
      HOTSPOT_PASS="$2"
      shift 2
      ;;
    --wifi-iface)
      HOTSPOT_IFACE="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1"
      echo "Usage: $0 [--seed] [--setup-hotspot] [--ssid NAME] [--wifi-pass PASSWORD] [--wifi-iface IFACE]"
      exit 1
      ;;
  esac
done

echo "============================================================"
echo " IVLMF Jetson Edge Provisioning"
echo " Repo Root : ${APP_DIR}"
echo " Arch      : $(uname -m) | User: $(whoami)"
echo "============================================================"

# --- 1. Hardware Pre-Flight Checks (Thermal & Disk Space) ---
echo "[1/7] Running hardware safety pre-flight checks..."
MAX_TEMP_C=0
for tz in /sys/devices/virtual/thermal/thermal_zone*/temp; do
  if [[ -r "$tz" ]]; then
    raw_t=$(cat "$tz" 2>/dev/null || echo 0)
    temp_c=$((raw_t / 1000))
    if (( temp_c > MAX_TEMP_C && temp_c < 150 )); then
      MAX_TEMP_C=$temp_c
    fi
  fi
done

if (( MAX_TEMP_C > 0 )); then
  echo "  -> Current peak thermal sensor: ${MAX_TEMP_C}°C"
  if (( MAX_TEMP_C >= 82 )); then
    echo "ERROR: Board temperature (${MAX_TEMP_C}°C) is too high. Check heatsink/fan airflow before deploying."
    exit 1
  fi
fi

FREE_KB=$(df -Pk "${APP_DIR}" | awk 'NR==2 {print $4}')
FREE_MB=$((FREE_KB / 1024))
echo "  -> Available disk space: ${FREE_MB} MB"
if (( FREE_MB < 2048 )); then
  echo "ERROR: Less than 2 GB free disk space (${FREE_MB} MB). Free space before installing dependencies."
  exit 1
fi

# --- 2. Install Targeted OS Packages (NEVER dist-upgrade JetPack!) ---
echo "[2/7] Ensuring PostgreSQL, Python venv, and Caddy are installed..."
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  postgresql \
  postgresql-contrib \
  python3-venv \
  python3-pip \
  curl \
  ca-certificates \
  debian-keyring \
  debian-archive-keyring \
  apt-transport-https

if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
    | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg --yes
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends caddy
fi

# --- 3. Configure Local PostgreSQL Database ---
echo "[3/7] Configuring local PostgreSQL database '${DB_NAME}'..."
sudo systemctl enable --now postgresql

sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'" | grep -q 1 \
  || sudo -u postgres psql -c "CREATE USER ${DB_USER} WITH PASSWORD '${DB_PASS}';"

sudo -u postgres psql -c "ALTER USER ${DB_USER} WITH PASSWORD '${DB_PASS}';" >/dev/null

sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1 \
  || sudo -u postgres psql -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"

sudo -u postgres psql -d "${DB_NAME}" -c "CREATE EXTENSION IF NOT EXISTS pgcrypto;" >/dev/null

ENV_FILE="${BACKEND_DIR}/app/.env"
cat > "${ENV_FILE}" <<EOF
DATABASE_URL=postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}
DEPLOYMENT_ROLE=edge
CORS_ORIGINS=*
EOF
chmod 600 "${ENV_FILE}"

# --- 4. Setup Isolated Backend Python Environment & ONNX Runtime ---
echo "[4/7] Setting up isolated Python virtual environment..."
if [[ ! -d "${BACKEND_DIR}/.venv" ]]; then
  python3 -m venv "${BACKEND_DIR}/.venv"
fi

VENV_PY="${BACKEND_DIR}/.venv/bin/python"
VENV_PIP="${BACKEND_DIR}/.venv/bin/pip"
VENV_ALEMBIC="${BACKEND_DIR}/.venv/bin/alembic"

"${VENV_PIP}" install --upgrade pip wheel

# Install core backend packages (excluding CPU onnxruntime first on aarch64 so we can prefer GPU)
grep -v -E '^\s*onnxruntime' "${BACKEND_DIR}/requirements.txt" > /tmp/ivlmf_base_reqs.txt
"${VENV_PIP}" install -r /tmp/ivlmf_base_reqs.txt
rm -f /tmp/ivlmf_base_reqs.txt

if [[ "$(uname -m)" == "aarch64" ]]; then
  echo "  -> Detected Jetson ARM64 (aarch64): attempting JetPack GPU onnxruntime-gpu install..."
  if ! "${VENV_PIP}" install --extra-index-url "${JETSON_CUDA_INDEX}" onnxruntime-gpu; then
    echo "  -> JetPack GPU wheel index did not match Python/CUDA version; falling back cleanly to CPU onnxruntime..."
    "${VENV_PIP}" install "onnxruntime>=1.20,<2.0"
  fi
else
  "${VENV_PIP}" install "onnxruntime>=1.20,<2.0"
fi

# --- 5. Run Alembic Migrations & Optional Dataset Seed ---
echo "[5/7] Applying Alembic schema migrations..."
pushd "${BACKEND_DIR}" >/dev/null
"${VENV_ALEMBIC}" upgrade head

if [[ "${RUN_SEED}" == "true" ]]; then
  if [[ -f "${APP_DIR}/data/cleaned_ivlmf_v2.csv" ]]; then
    echo "  -> Seeding database from data/cleaned_ivlmf_v2.csv..."
    "${VENV_PY}" -m app.seed
  else
    echo "  -> WARNING: --seed requested, but data/cleaned_ivlmf_v2.csv was not found. Skipping seed."
  fi
fi
popd >/dev/null

# --- 6. Install systemd Service & Local HTTPS Reverse Proxy (Caddy) ---
echo "[6/7] Configuring systemd service and Caddy local HTTPS server..."
RUN_USER="$(whoami)"

sudo tee /etc/systemd/system/ivlmf-backend.service >/dev/null <<EOF
[Unit]
Description=IVLMF Offline-First FastAPI & Edge AI Service
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${BACKEND_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${BACKEND_DIR}/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port ${BACKEND_PORT} --workers 1
Restart=on-failure
RestartSec=3
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable ivlmf-backend.service
sudo systemctl restart ivlmf-backend.service

sudo mkdir -p "${WEB_ROOT}"
if [[ -d "${FRONTEND_DIST}" ]]; then
  sudo rm -rf "${WEB_ROOT:?}"/*
  sudo cp -r "${FRONTEND_DIST}"/* "${WEB_ROOT}/"
  echo "  -> Published built Tablet PWA assets to ${WEB_ROOT}"
else
  echo "  -> NOTE: ${FRONTEND_DIST} not found yet. Build on PC via deploy_to_jetson.ps1 or run 'npm run build' in apps/frontend."
fi

# Build explicit HTTPS site addresses (hotspot 10.42.0.1 + all current LAN/USB IPs)
# so Caddy's `tls internal` issues valid IP certificates without ERR_SSL_PROTOCOL_ERROR.
CADDY_HTTPS_SITES="https://10.42.0.1"
for ip in $(hostname -I 2>/dev/null || true); do
  if [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ && "$ip" != "10.42.0.1" && "$ip" != 127.* ]]; then
    CADDY_HTTPS_SITES="${CADDY_HTTPS_SITES}, https://${ip}"
  fi
done

sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
{
    local_certs
}

${CADDY_HTTPS_SITES} {
    tls internal

    handle /api/* {
        reverse_proxy 127.0.0.1:${BACKEND_PORT}
    }

    handle_path /ca.crt {
        root * /var/lib/caddy/.local/share/caddy/pki/authorities/local
        rewrite * /root.crt
        file_server
    }

    handle {
        root * ${WEB_ROOT}
        header /sw.js Cache-Control "no-cache, no-store, must-revalidate"
        header /registerSW.js Cache-Control "no-cache, no-store, must-revalidate"
        header /index.html Cache-Control "no-cache"
        try_files {path} /index.html
        file_server
    }
}

http://:8080 {
    handle /api/* {
        reverse_proxy 127.0.0.1:${BACKEND_PORT}
    }

    handle {
        root * ${WEB_ROOT}
        header /sw.js Cache-Control "no-cache, no-store, must-revalidate"
        header /registerSW.js Cache-Control "no-cache, no-store, must-revalidate"
        header /index.html Cache-Control "no-cache"
        try_files {path} /index.html
        file_server
    }
}
EOF

sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable caddy
sudo systemctl restart caddy

# --- 7. Optional Offline Workshop Wi-Fi Hotspot ---
if [[ "${SETUP_HOTSPOT}" == "true" ]]; then
  if [[ -z "${HOTSPOT_IFACE}" ]]; then
    HOTSPOT_IFACE="$(nmcli -t -f DEVICE,TYPE device status 2>/dev/null | awk -F: '$2=="wifi"{print $1; exit}')"
    HOTSPOT_IFACE="${HOTSPOT_IFACE:-wlan0}"
  fi
  echo "[7/7] Configuring offline Workshop Wi-Fi Hotspot '${HOTSPOT_SSID}' on ${HOTSPOT_IFACE}..."
  if (( ${#HOTSPOT_PASS} < 8 )); then
    echo "ERROR: Wi-Fi WPA2 password must be at least 8 characters."
    exit 1
  fi
  sudo nmcli radio wifi on
  if nmcli connection show "IVLMF-Hotspot" >/dev/null 2>&1; then
    sudo nmcli connection delete "IVLMF-Hotspot"
  fi
  sudo nmcli device wifi hotspot \
    ifname "${HOTSPOT_IFACE}" \
    con-name "IVLMF-Hotspot" \
    ssid "${HOTSPOT_SSID}" \
    band bg \
    password "${HOTSPOT_PASS}"
  sudo nmcli connection modify "IVLMF-Hotspot" connection.autoconnect yes connection.autoconnect-priority 100 ipv4.method shared
  sudo nmcli connection up "IVLMF-Hotspot"
else
  echo "[7/7] Skipping Wi-Fi hotspot creation (pass --setup-hotspot when connected via Ethernet/HDMI)."
fi

# --- Smoke Test ---
echo "Waiting for IVLMF Edge Backend health check..."
for i in {1..15}; do
  if curl -fsS "http://127.0.0.1:${BACKEND_PORT}/api/health" >/tmp/ivlmf_health.json 2>/dev/null; then
    break
  fi
  sleep 1
done

echo ""
echo "============================================================"
echo " IVLMF Jetson Deployment Complete!"
cat /tmp/ivlmf_health.json 2>/dev/null || true
echo ""
LAN_IP="$(hostname -I | awk '{print $1}')"
echo " Tablet HTTPS URL (QR Camera + PWA): https://${LAN_IP}"
echo " Tablet Root CA Cert (install once): https://${LAN_IP}/ca.crt"
echo " Plain HTTP Fallback URL           : http://${LAN_IP}:8080"
echo " Direct FastAPI Docs               : http://${LAN_IP}:${BACKEND_PORT}/docs"
echo ""
echo " SAFE SHUTDOWN REMINDER: Always run 'sudo shutdown -h now'"
echo " and wait for LEDs/fan to stop before unplugging Jetson power."
echo "============================================================"
