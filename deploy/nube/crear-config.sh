#!/usr/bin/env bash
# Crea deploy/nube/.env para el servidor de la nube (D92). Las claves nunca se muestran en pantalla.
#
#   bash crear-config.sh --oficina /ruta/.env-de-la-oficina
#
# --oficina: el archivo .env de la computadora de la oficina (copiado al servidor con scp). De él se toman
#   JWT_SECRET y SRI_CERT_SECRET, que deben ser los mismos: con ellos están cifradas la firma electrónica
#   del SRI, los códigos de verificación en dos pasos y las cajas vinculadas. Después de usarlo, bórrelo.
#   Sin --oficina se crean claves nuevas (solo para una instalación desde cero, sin datos de la oficina).
#
# La dirección del ERP en la red privada (https://<servidor>.<su-red>.ts.net) se toma de Tailscale.
set -euo pipefail
cd "$(dirname "$0")"

OFICINA=""
while [ $# -gt 0 ]; do
  case "$1" in
    --oficina) OFICINA="${2:-}"; shift 2 ;;
    *) echo "Opción desconocida: $1"; exit 1 ;;
  esac
done

if [ -e .env ]; then echo "Ya existe .env en esta carpeta. Si de verdad quiere crearlo de nuevo, muévalo antes (no se sobrescribe)."; exit 1; fi

# Nombre del servidor en la red privada (MagicDNS), por ejemplo erp.tail1234.ts.net.
NOMBRE="${ERP_NOMBRE_PRUEBA:-}"
if [ -z "$NOMBRE" ] && command -v tailscale >/dev/null 2>&1; then
  NOMBRE="$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("Self",{}).get("DNSName","").rstrip("."))' 2>/dev/null || true)"
fi
if [ -z "$NOMBRE" ]; then
  echo "Tailscale no está conectado en este servidor. Ejecute primero preparar-servidor.sh (paso 2 de la guía)."
  exit 1
fi

aleatoria() { openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48; }
# El archivo de Windows trae \r al final; si la clave no está, devuelve vacío (sin cortar el script).
de_oficina() { { grep -E "^$1=" "$OFICINA" || true; } | tail -n1 | cut -d= -f2- | sed -e 's/\r$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

if [ -n "$OFICINA" ]; then
  [ -r "$OFICINA" ] || { echo "No se puede leer $OFICINA"; exit 1; }
  JWT="$(de_oficina JWT_SECRET)"
  SRI="$(de_oficina SRI_CERT_SECRET)"
  if [ "${#JWT}" -lt 32 ]; then echo "El archivo de la oficina no tiene un JWT_SECRET válido."; exit 1; fi
  if [ -z "$SRI" ]; then
    # La oficina nunca definió SRI_CERT_SECRET: la firma está cifrada con JWT_SECRET.
    SRI="$JWT"
  fi
  echo "Claves tomadas de la oficina (no se muestran)."
else
  JWT="$(aleatoria)"
  SRI="$(aleatoria)"
  echo "Instalación nueva: claves creadas al azar (no se muestran)."
fi

umask 077
cat >.env <<EOF
# Creado por crear-config.sh el $(date '+%Y-%m-%d %H:%M'). No lo comparta ni lo suba a GitHub.
ERP_URL=https://$NOMBRE
DATABASE_PASSWORD=$(aleatoria)
JWT_SECRET=$JWT
SRI_CERT_SECRET=$SRI
COPIAS_DIR=/srv/erp/copias
TZ=America/Guayaquil
EOF
chmod 600 .env
echo "Listo: deploy/nube/.env (solo lo puede leer este usuario)."
echo "ERP:   https://$NOMBRE"
echo "Cajas: https://$NOMBRE:8443"
echo "Guarde una copia de este archivo en un lugar seguro (por ejemplo su gestor de contraseñas): sin él no se recupera la firma del SRI."
