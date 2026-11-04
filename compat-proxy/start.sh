#!/bin/sh
set -eu

: "${BACKEND_PRIVATE_ORIGIN:?Set a private backend HTTP origin including the listening port}"
case "$BACKEND_PRIVATE_ORIGIN" in
  http://*.railway.internal:[0-9]*) ;;
  *) echo "BACKEND_PRIVATE_ORIGIN must be http://<service>.railway.internal:<port>" >&2; exit 1 ;;
esac
backend_address=${BACKEND_PRIVATE_ORIGIN#http://}
backend_host=${backend_address%:*}
backend_port=${backend_address##*:}
case "$backend_host" in
  *[!a-zA-Z0-9.-]*) echo "Invalid private backend hostname" >&2; exit 1 ;;
esac
case "$backend_port" in
  ''|*[!0-9]*) echo "Invalid backend port" >&2; exit 1 ;;
esac
if [ "$backend_port" -lt 1 ] || [ "$backend_port" -gt 65535 ]; then
  echo "Invalid backend port" >&2
  exit 1
fi

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
