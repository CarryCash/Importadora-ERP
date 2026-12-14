#!/usr/bin/env bash
# Deja listo y asegurado un servidor nuevo Ubuntu 24.04 para el ERP (D92). Se ejecuta UNA vez, como root:
#
#   bash preparar-servidor.sh
#
# Antes: el servidor debe tener su llave SSH (la que se elige al crearlo) y usted debe tener su cuenta de
# Tailscale (red privada). Durante el script se abre un enlace para unir el servidor a su red privada.
#
# Qué hace:
#   1. Actualiza el sistema y activa las actualizaciones de seguridad automáticas.
#   2. Crea el usuario «erp» (con su misma llave SSH) y prohíbe entrar como root o con contraseña.
#   3. Une el servidor a su red privada Tailscale con el nombre «erp».
#   4. Firewall: CIERRA el servidor a internet. Solo se entra por la red privada (también SSH).
#      Si algún día no puede entrar, use la consola web del proveedor del servidor.
#   5. Memoria de intercambio (swap) para poder compilar el ERP en un servidor pequeño.
#   6. Instala Docker (repositorio oficial) y prepara /srv/erp (programa y copias).
#   7. Publica el ERP y la entrada de cajas SOLO en la red privada, con HTTPS («tailscale serve»).
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "Ejecútelo como root (sudo bash preparar-servidor.sh)."; exit 1; fi
. /etc/os-release
if [ "${ID:-}" != "ubuntu" ]; then echo "Este script es para Ubuntu (24.04 recomendado). Encontrado: ${PRETTY_NAME:-desconocido}."; exit 1; fi

KEYS=/root/.ssh/authorized_keys
if [ ! -s "$KEYS" ]; then
  echo "No hay llave SSH en $KEYS. Cree el servidor con su llave SSH antes de seguir (si no, quedaría fuera)."
  exit 1
fi

echo "== 1. Sistema al día y actualizaciones automáticas"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get -y -q upgrade
apt-get -y -q install ufw fail2ban unattended-upgrades rclone gnupg ca-certificates curl git python3
timedatectl set-timezone America/Guayaquil || true
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

echo "== 2. Usuario «erp» y SSH solo con llave"
if ! id erp >/dev/null 2>&1; then
  adduser --disabled-password --gecos "ERP" erp
fi
usermod -aG sudo erp
# Sudo sin contraseña: el usuario no tiene contraseña (solo entra con llave).
echo "erp ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/90-erp
chmod 440 /etc/sudoers.d/90-erp
install -d -m 700 -o erp -g erp /home/erp/.ssh
install -m 600 -o erp -g erp "$KEYS" /home/erp/.ssh/authorized_keys
cat >/etc/ssh/sshd_config.d/10-erp.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
X11Forwarding no
EOF
sshd -t
systemctl reload ssh || systemctl reload sshd
cat >/etc/fail2ban/jail.d/erp.conf <<'EOF'
[sshd]
enabled = true
maxretry = 5
bantime = 1h
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban

echo "== 3. Red privada Tailscale"
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/${VERSION_CODENAME}.noarmor.gpg" -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/${VERSION_CODENAME}.tailscale-keyring.list" -o /etc/apt/sources.list.d/tailscale.list
  apt-get update -q
  apt-get -y -q install tailscale
fi
systemctl enable --now tailscaled
if ! tailscale status >/dev/null 2>&1; then
  echo
  echo "Abra el enlace que aparece abajo e ingrese con su cuenta de Tailscale para unir este servidor a su red privada."
  tailscale up --hostname=erp
fi
NOMBRE="$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')"
[ -n "$NOMBRE" ] || { echo "Tailscale no quedó conectado. Vuelva a ejecutar el script."; exit 1; }
echo "Servidor en la red privada: $NOMBRE"

echo "== 4. Firewall: cerrado a internet, abierto solo a la red privada"
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
# Todo lo que llega por la red privada (SSH, ERP, cajas).
ufw allow in on tailscale0
# Conexión directa de Tailscale entre equipos (sin esto también funciona, por relevo).
ufw allow 41641/udp
ufw --force enable

echo "== 5. Memoria de intercambio"
if ! swapon --show | grep -q .; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

echo "== 6. Docker (repositorio oficial) y carpetas"
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get -y -q install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
usermod -aG docker erp
install -d -m 755 -o erp -g erp /srv/erp
install -d -m 700 /srv/erp/copias
install -d -m 700 /etc/erp

echo "== 7. Publicar el ERP solo en la red privada (HTTPS)"
if tailscale serve --bg --https=443 http://127.0.0.1:3000 && tailscale serve --bg --https=8443 http://127.0.0.1:3002; then
  echo "ERP:   https://$NOMBRE"
  echo "Cajas: https://$NOMBRE:8443"
else
  echo "No se pudo publicar con HTTPS. En la consola de Tailscale active «MagicDNS» y «HTTPS Certificates» (DNS) y ejecute:"
  echo "  sudo tailscale serve --bg --https=443 http://127.0.0.1:3000"
  echo "  sudo tailscale serve --bg --https=8443 http://127.0.0.1:3002"
fi

echo
echo "Listo. El servidor ya NO se ve desde internet. Desde una computadora de su red privada entre con:"
echo "  ssh erp@$NOMBRE"
echo "Pruébelo en otra ventana ANTES de cerrar esta. Siga la guía: crear-config.sh y encender el ERP."
