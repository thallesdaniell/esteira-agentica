#!/usr/bin/env bash
# Lê a URL da base de eventos de events/config/events-url.txt (primeira linha que não é
# comentário nem vazia). Arquivo alternativo: EVENTS_URL_FILE.
#
#   scripts/events-url.sh                imprime a URL; sai 3 se for placeholder, 4 se inválida
#   scripts/events-url.sh --github-env   (workflows) com URL válida grava EVENTS_URL em
#                                        $GITHUB_ENV; senão ::warning:: e EVENTS_URL vazio
#                                        (os emissores pulam o envio e guardam o NDJSON). Sai 0.
set -euo pipefail

file="${EVENTS_URL_FILE:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/events/config/events-url.txt}"
url=""
if [[ -f "$file" ]]; then
  url="$(grep -Ev '^[[:space:]]*(#|$)' "$file" | head -1 | sed -E 's/^[[:space:]]+|[[:space:]]+$//g' || true)"
fi

status=ok
if [[ -z "$url" || "$url" == *"<"* || "$url" == *">"* ]]; then
  status=placeholder
elif [[ ! "$url" =~ ^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+/?$ ]]; then
  status=invalid
fi
url="${url%/}"

if [[ "${1:-}" == "--github-env" ]]; then
  case "$status" in
    ok)
      echo "base de eventos: $url (events/config/events-url.txt)"
      echo "EVENTS_URL=$url" >> "${GITHUB_ENV:-/dev/null}" ;;
    placeholder)
      echo "::warning title=base de eventos::events/config/events-url.txt ainda é placeholder; envio de eventos pulado (ficam no artifact events-pending-*). Preencha a URL do Worker no arquivo."
      echo "EVENTS_URL=" >> "${GITHUB_ENV:-/dev/null}" ;;
    invalid)
      echo "::warning title=base de eventos::events/config/events-url.txt tem uma URL inválida ($url); envio de eventos pulado. Esperado https://<worker>.<subdominio>.workers.dev."
      echo "EVENTS_URL=" >> "${GITHUB_ENV:-/dev/null}" ;;
  esac
  exit 0
fi

case "$status" in
  ok) echo "$url" ;;
  placeholder) echo "events-url: $file ainda é placeholder" >&2; exit 3 ;;
  invalid) echo "events-url: URL inválida em $file: $url" >&2; exit 4 ;;
esac
