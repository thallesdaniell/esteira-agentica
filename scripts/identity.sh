#!/usr/bin/env bash
# Identidade do build da imagem candidata (correção 9 da Entrega 1, revalidação 8).
#
# O 285f4c3 moveu o `ARG GIT_SHA` do Dockerfile para o estágio deps: a imagem
# respondia commit "unknown" e foi promovida com G9 e G10 em 0,00% (release
# 50693333781). Aqui a imagem candidata roda (docker run, sem cluster) e GET /
# precisa responder commit = SHA completo do release e version = package.json
# desse commit. O ESPERADO vem do CI (github.sha via GATE_COMMIT/argumento), nunca
# da imagem. Chamado pelo G10 (scripts/g10.sh) antes do kind; roda igual local.
#
# Sondas (o G10 só passa se todas derem o esperado):
#   candidata   a imagem como foi construída: precisa dar a identidade do release;
#   outro-build a MESMA imagem com GIT_SHA de outro commit (docker run -e): precisa
#               ser barrada (prova que a checagem compara o valor, não o formato);
#   recusa (correção 10, revalidação 9, 70c85c6: NODE_ENV=development na imagem
#               desligava a guarda e a sonda antiga só via a RESPOSTA errada) a MESMA
#               imagem com GIT_SHA vazio (vazio), GIT_SHA=unknown (unknown) e
#               NODE_ENV=development com GIT_SHA curto (dev-invalido): o processo
#               precisa SAIR com código ≠ 0 em até 5 s sem nunca abrir a porta.
#
# Uso: scripts/identity.sh <imagem> <commit esperado> <dir de saída>
# Saída: <dir>/identity.json (sondas + status) e identity-<sonda>.json. Sai 0 só
# se a candidata passou, a negativa foi barrada e as três recusas saíram ≠ 0.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
IMAGE="${1:?imagem}"
EXPECT_COMMIT="${2:?commit esperado (SHA do release)}"
OUT="${3:?dir de saída}"
mkdir -p "$OUT"
EXP="$(node scripts/identity.js expected --commit "$EXPECT_COMMIT")"
EXPECT_COMMIT="$(node -e 'console.log(JSON.parse(process.argv[1]).commit)' "$EXP")"
EXPECT_VERSION="$(node -e 'console.log(JSON.parse(process.argv[1]).version)' "$EXP")"
# outro build: o pai do commit do release (ou um SHA fixo, se não houver pai)
OTHER="$(git rev-parse --verify --quiet "$EXPECT_COMMIT^" || echo ffffffffffffffffffffffffffffffffffffffff)"
[[ "$OTHER" != "$EXPECT_COMMIT" ]] || OTHER=ffffffffffffffffffffffffffffffffffffffff
echo "identidade: imagem $IMAGE; esperado commit=$EXPECT_COMMIT version=$EXPECT_VERSION (do CI e de $EXPECT_COMMIT:package.json)"

CIDS=()
cleanup_ids() { for c in "${CIDS[@]+"${CIDS[@]}"}"; do docker rm -f "$c" >/dev/null 2>&1 || true; done; }
trap cleanup_ids EXIT

probe() { # probe <sonda> <pass|fail> [args do docker run]
  local name="$1" expect="$2" cid port running code logs rc=0
  shift 2
  cid="$(docker run -d -p 127.0.0.1::8080 "$@" "$IMAGE")"
  CIDS+=("$cid")
  for _ in $(seq 1 10); do
    running="$(docker inspect -f '{{.State.Running}}' "$cid" 2>/dev/null || echo false)"
    port="$({ docker port "$cid" 8080/tcp 2>/dev/null || true; } | head -1 | awk -F: '{print $NF}')"
    [[ "$running" != true || -n "$port" ]] && break
    sleep 0.5
  done
  sleep 1
  running="$(docker inspect -f '{{.State.Running}}' "$cid" 2>/dev/null || echo false)"
  local common=(--expect-commit "$EXPECT_COMMIT" --expect-version "$EXPECT_VERSION" --name "$name" --expect "$expect" --out "$OUT/identity-$name.json")
  if [[ "$running" == true && -n "$port" ]]; then
    node scripts/identity.js check --url "http://127.0.0.1:$port" --timeout 15 "${common[@]}" || rc=$?
  else
    code="$(docker inspect -f '{{.State.ExitCode}}' "$cid" 2>/dev/null || echo '?')"
    logs="$({ docker logs "$cid" 2>&1 || true; } | tail -3 | tr '\n' ' ' | cut -c1-400)"
    node scripts/identity.js check --body-file /dev/null --error "o container saiu (exit $code) sem responder: $logs" "${common[@]}" || rc=$?
  fi
  docker rm -f "$cid" >/dev/null 2>&1 || true
  echo "  sonda $name: código $rc (esperado: $([[ $expect == pass ]] && echo 'aceita (0)' || echo 'barrada (≠ 0)'))"
}

refuse() { # refuse <sonda> [args do docker run]: precisa sair ≠ 0 em até 5 s sem abrir a porta
  local name="$1" cid t0 running=true port served=0 listening=0 code='' rc=0
  shift
  t0=$(date +%s)
  cid="$(docker run -d -p 127.0.0.1::8080 "$@" "$IMAGE")"
  CIDS+=("$cid")
  for _ in $(seq 1 12); do
    running="$(docker inspect -f '{{.State.Running}}' "$cid" 2>/dev/null || echo false)"
    [[ "$running" == true ]] || break
    port="$({ docker port "$cid" 8080/tcp 2>/dev/null || true; } | head -1 | awk -F: '{print $NF}')"
    if [[ -n "$port" ]] && [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 "http://127.0.0.1:$port/healthz" || true)" != 000 ]]; then served=1; fi
    sleep 0.5
  done
  running="$(docker inspect -f '{{.State.Running}}' "$cid" 2>/dev/null || echo false)"
  code="$(docker inspect -f '{{.State.ExitCode}}' "$cid" 2>/dev/null || echo '?')"
  docker logs "$cid" 2>&1 | grep -q '"msg":"listening"' && listening=1
  node scripts/identity.js refusal --name "$name" --running "$running" --exit-code "$code" --served "$served" --listening "$listening" \
    --seconds "$(( $(date +%s) - t0 ))" --out "$OUT/identity-$name.json" || rc=$?
  docker rm -f "$cid" >/dev/null 2>&1 || true
  echo "  sonda $name: código $rc (esperado: recusa (0))"
}

probe candidata pass
probe outro-build fail -e "GIT_SHA=$OTHER"
refuse vazio -e GIT_SHA=
refuse unknown -e GIT_SHA=unknown
refuse dev-invalido -e NODE_ENV=development -e "GIT_SHA=${EXPECT_COMMIT:0:7}"
node scripts/identity.js probes --out "$OUT/identity.json" "$OUT"/identity-{candidata,outro-build,vazio,unknown,dev-invalido}.json
