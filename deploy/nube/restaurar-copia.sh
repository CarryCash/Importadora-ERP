#!/usr/bin/env bash
# Carga en el servidor una copia de la base (D92): los datos de la oficina al mudarse a la nube,
# o una copia propia del servidor si algo sale mal. REEMPLAZA todos los datos actuales del servidor.
#
#   bash restaurar-copia.sh /ruta/erp-AAAAMMDD-HHMMSS.dump
#
# Antes de reemplazar, guarda una copia de lo que hay ahora en la carpeta de copias (antes-de-restaurar-*.dump).
set -euo pipefail
cd "$(dirname "$0")"

ARCHIVO="${1:-}"
[ -r "$ARCHIVO" ] || { echo "Indique el archivo .dump a cargar."; exit 1; }
[ -r .env ] || { echo "Falta .env: ejecute primero crear-config.sh."; exit 1; }
DC=(docker compose --env-file .env)
COPIAS="$( { grep -E '^COPIAS_DIR=' .env || true; } | tail -n1 | cut -d= -f2- | sed 's/\r$//')"
COPIAS="${COPIAS:-/srv/erp/copias}"

echo "Esto REEMPLAZA todos los datos del ERP en este servidor con: $(basename "$ARCHIVO")"
read -r -p "Escriba SI para continuar: " RESPUESTA
[ "$RESPUESTA" = "SI" ] || { echo "Cancelado."; exit 1; }

"${DC[@]}" up -d db
until "${DC[@]}" exec -T db pg_isready -U postgres -d importadora >/dev/null 2>&1; do sleep 2; done

# El ERP se detiene para que nadie escriba durante la carga.
"${DC[@]}" stop backend frontend 2>/dev/null || true

ANTES="$COPIAS/antes-de-restaurar-$(date +%Y%m%d-%H%M%S).dump"
if "${DC[@]}" exec -T db psql -U postgres -d importadora -tAc "SELECT 1 FROM information_schema.tables WHERE table_name='users'" | grep -q 1; then
  "${DC[@]}" exec -T db pg_dump -U postgres -d importadora --format=custom | sudo tee "$ANTES" >/dev/null
  echo "Copia de lo anterior: $ANTES"
fi

"${DC[@]}" exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS importadora WITH (FORCE);" -c "CREATE DATABASE importadora;"
"${DC[@]}" exec -T db pg_restore -U postgres -d importadora --no-owner --no-privileges --exit-on-error <"$ARCHIVO"
echo "Datos cargados. Iniciando el ERP (aplica las migraciones pendientes)…"
"${DC[@]}" up -d
echo "Listo."
