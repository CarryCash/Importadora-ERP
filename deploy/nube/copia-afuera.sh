#!/usr/bin/env bash
# Copia CIFRADA fuera del servidor (D92). La ejecuta cron cada día (ver la guía); también a mano:
#
#   sudo bash copia-afuera.sh
#
# Toma la copia más reciente que hizo el ERP en /srv/erp/copias, la cifra con una frase que solo
# está en este servidor y en su gestor de contraseñas (AES-256, gpg) y la sube con rclone (Cloudflare R2
# u otra nube). Quien obtenga el archivo de la nube no puede leerlo sin esa frase.
#
# Configuración en /etc/erp/copia-afuera.conf (solo root):
#   DESTINO=r2:erp-copias        # remoto de rclone y carpeta (rclone config)
#   DIAS_EN_LA_NUBE=90           # se borran en la nube las copias más antiguas
# Frase de cifrado en /etc/erp/frase-copias (solo root). Para restaurar:  gpg -d archivo.dump.gpg > archivo.dump
set -euo pipefail

CONF=/etc/erp/copia-afuera.conf
FRASE=/etc/erp/frase-copias
COPIAS=/srv/erp/copias
aviso() { logger -t erp-copia-afuera "$*"; echo "$*"; }

[ "$(id -u)" -eq 0 ] || { echo "Ejecútelo con sudo."; exit 1; }
[ -r "$CONF" ] || { aviso "Falta $CONF"; exit 1; }
[ -s "$FRASE" ] || { aviso "Falta la frase de cifrado en $FRASE"; exit 1; }
# shellcheck disable=SC1090
. "$CONF"
: "${DESTINO:?Falta DESTINO en $CONF}"
DIAS_EN_LA_NUBE="${DIAS_EN_LA_NUBE:-90}"

ULTIMA="$(find "$COPIAS" -maxdepth 1 -name 'erp-*.dump' -mmin -1560 -printf '%T@ %p\n' | sort -nr | head -n1 | cut -d' ' -f2-)"
if [ -z "$ULTIMA" ]; then
  aviso "No hay una copia del ERP de las últimas 26 horas en $COPIAS. Revise Configuración → Copias y nube."
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SALIDA="$TMP/$(basename "$ULTIMA").gpg"
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$FRASE" \
  --symmetric --cipher-algo AES256 --output "$SALIDA" "$ULTIMA"

rclone copyto "$SALIDA" "$DESTINO/$(basename "$SALIDA")" --immutable
rclone delete "$DESTINO" --min-age "${DIAS_EN_LA_NUBE}d" --include 'erp-*.dump.gpg'
aviso "Copia cifrada subida: $(basename "$SALIDA") → $DESTINO"
