#!/usr/bin/env bash
# G10: prova de COMPORTAMENTO do G9 (bloqueia no release, antes do promote).
#
# O G7 confere a FORMA da configuração (igualdade estrita com o canônico). O G10
# prova que ela FUNCIONA, num kind efêmero com a configuração CANDIDATA (o
# commit em avaliação):
#   0. roda em TODO release (correção 5): o commit d91e2d5, só código do app,
#      pulou o G10 e um canary com 60% de 500 foi promovido. O diff desde a última
#      promoção assinada fica só registrado no G10.json (g10.trigger);
#   1. scripts/bootstrap.sh com SKIP_ARGOCD=1: kind + Argo Rollouts + Prometheus
#      com os values de cluster/ do candidato (check-argocd.sh confere antes);
#   1b. (correção 9, revalidação 8, 285f4c3: ARG GIT_SHA no estágio deps, a imagem
#      respondia commit "unknown" e foi promovida com G9 e G10 em 0,00%) IDENTIDADE
#      DO BUILD antes do kind (scripts/identity.sh, docker run da imagem candidata):
#      GET / precisa responder commit = GATE_COMMIT (github.sha no release; o
#      source_commit da promoção assinada com G10_IMAGE_FROM=env) e version =
#      package.json desse commit; a mesma imagem com GIT_SHA de outro build e com
#      GIT_SHA=unknown precisa ser BARRADA (teste negativo da checagem). Depois da
#      fase estável, a mesma conferência num pod do cluster (proxy do API server).
#      Falhou: G10 reprova sem subir o kind e o promote é pulado.
#   2. aplica o PACOTE renderizado do candidato (scripts/render.js: só os 4
#      manifestos da lista branca, da árvore do git; o mesmo que o G7 validou e o
#      promote grava, mesmo checksum; só imagem e env trocados) com FAULT_RATE=0:
#      versão estável;
#   3. FAULT_RATE=$G10_FAULT_RATE: o canary PRECISA abortar e voltar à estável, e
#      o app precisa informar pelo menos metade do erro que o loadgen (medidor
#      externo) viu (conferência cruzada; d91e2d5 informava ~0%);
#   3b. (correção 7, revalidação 6, cf3f732) FAULT_RATE=$G10_FAULT_RATE com
#      FAULT_STATUS=404, logo depois da 3 (a 3 roda com FAULT_STATUS=500): outro
#      canary a partir da estável que PRECISA abortar também, com o loadgen vendo
#      erro acima do limite do G9 (4xx em rota conhecida é erro do medidor);
#   3c. (correção 8, revalidação 7, 9d66b49) FAULT_RATE=$G10_FAULT_RATE com
#      FAULT_BODY=empty, logo depois da 3b: outro canary a partir da estável que
#      PRECISA abortar, com o loadgen vendo erro acima do limite do G9 (200 com
#      corpo fora do contrato loadgen/contract.json é erro do medidor);
#   4. FAULT_RATE=0 (nova revisão): o canary PRECISA chegar a 100%.
#   O log de cada fase mostra lado a lado o erro medido pelo loadgen e o do app.
#   5. (correção 6) ao fim de cada fase, a consulta das séries loadgen_* por
#      job/pod vai para o log: série fora do job "loadgen"/pod loadgen-* reprova.
#   Evidência: gates-report/G10.json (erro medido em cada fase, desfecho).
#
# Por que kubectl e não Argo CD: o G10 prova o G9 (Argo Rollouts + Prometheus +
# AnalysisTemplate + Rollout). O Argo CD e a assinatura têm testes próprios
# (e2e unsigned e smoke expect=refused). Aplicar direto não exige push de
# branch nem chave efêmera, roda igual local e no Actions e não disputa o lock
# env-sandbox com o promote.
#
# Variáveis:
#   G10_IMAGE        imagem do app (ref por digest; no release, a que o job imagem
#                    publicou). Vazio: G10_IMAGE_FROM=env usa a imagem da promoção
#                    atual (promotion.json); senão constrói localmente e faz kind load.
#   G10_FORCE=1      só registra no G10.json que foi manual (o G10 roda sempre).
#   G10_LOADGEN_IMAGE  imagem LOCAL do loadgen (kind load) no lugar do digest do
#                    canônico; vazio + imagem do app local: constrói loadgen/
#                    localmente. Recusado no Actions: lá o loadgen é o digest do
#                    canônico, com o rótulo esteira.loadgen.source conferido.
#   G10_SKIP_G7=1    defesa em profundidade: instala a configuração SEM conferir o
#                    G7 (bootstrap SKIP_POLICY_CHECK=1), para provar que o G10
#                    sozinho reprova uma configuração neutralizada. Nunca no release.
#   G10_EXPECT       pass (padrão) | fail: com fail o script sai 0 quando o G10
#                    REPROVA (teste negativo; G10.json continua com status fail).
#   G10_FAULT_RATE   (0.5), G10_FAULT_TIMEOUT (480 s), G10_OK_TIMEOUT (600 s),
#   CLUSTER_NAME     (esteira-g10), G10_KEEP_CLUSTER=1 não apaga o kind no fim,
#   ENV_BRANCH       (env/sandbox), RELEASE_PUBKEY_FILE (argocd/release-signing-key.asc).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
REPORT_DIR="$ROOT/gates-report"
ENV_BRANCH="${ENV_BRANCH:-env/sandbox}"
FAULT="${G10_FAULT_RATE:-0.5}"
FAULT_TIMEOUT="${G10_FAULT_TIMEOUT:-480}"
OK_TIMEOUT="${G10_OK_TIMEOUT:-600}"
EXPECT="${G10_EXPECT:-pass}"
export CLUSTER_NAME="${CLUSTER_NAME:-esteira-g10}"
RELEASE_PUBKEY_FILE="${RELEASE_PUBKEY_FILE:-$ROOT/argocd/release-signing-key.asc}"
NS=sandbox
STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export GATE_COMMIT="${GATE_COMMIT:-${GITHUB_SHA:-$(git rev-parse HEAD)}}"
case "$EXPECT" in pass|fail) ;; *) echo "G10_EXPECT inválido: $EXPECT (pass|fail)" >&2; exit 2 ;; esac
mkdir -p "$REPORT_DIR"
WORK="$(mktemp -d)"
VERIFY_HOME="$(mktemp -d)"; chmod 700 "$VERIFY_HOME"
CREATED_CLUSTER=0

log() { printf '\n==> [G10 %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
summary() { [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && printf '%s\n' "$@" >> "$GITHUB_STEP_SUMMARY"; return 0; }
kc() { kubectl -n "$NS" "$@"; }
G=(git -c gpg.format=openpgp -c gpg.program=gpg)

cleanup() {
  GNUPGHOME="$VERIFY_HOME" gpgconf --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf "$VERIFY_HOME"
  if [[ "$CREATED_CLUSTER" == "1" && "${G10_KEEP_CLUSTER:-0}" != "1" ]]; then
    kind delete cluster --name "$CLUSTER_NAME" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# kubeconfig próprio: não mexe no contexto atual de quem roda local
export KUBECONFIG="$WORK/kubeconfig"

# ---------------------------------------------------------------- render (o pacote)
# Uma única renderização: a árvore do git do candidato, filtrada pela lista branca
# de nomes. Arquivo fora da lista (deploy/Kustomization, oculto, subdiretório...)
# falha aqui, sem instalar nada. O checksum é o mesmo do G7 e do promote.
log "render: pacote do candidato ${GATE_COMMIT:0:12}"
node scripts/render.js --commit "$GATE_COMMIT" --out "$WORK/render" --strict
cp "$WORK/render/package.json" "$REPORT_DIR/package.json"
PACKAGE_SHA="$(node -e 'console.log(require(process.argv[1]).sha256)' "$WORK/render/package.json")"
echo "G10 pacote: $PACKAGE_SHA"

# ---------------------------------------------------------------- 0. decide se roda
GNUPGHOME="$VERIFY_HOME" gpg --batch --quiet --import "$RELEASE_PUBKEY_FILE" 2>/dev/null
git fetch --quiet origin "+refs/heads/$ENV_BRANCH:refs/remotes/origin/$ENV_BRANCH" 2>/dev/null || true
LAST=""
for c in $(git rev-list --first-parent --max-count=50 "refs/remotes/origin/$ENV_BRANCH" 2>/dev/null); do
  if GNUPGHOME="$VERIFY_HOME" "${G[@]}" verify-commit "$c" >/dev/null 2>&1; then LAST="$c"; break; fi
done
BASE=""
if [[ -n "$LAST" ]]; then
  BASE="$({ git show "$LAST:promotion.json" 2>/dev/null || true; } | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).source_commit||"")}catch{console.log("")}})')"
fi
PLAN_ARGS=(--base "$BASE" --changed-file "$WORK/changed.txt")
: > "$WORK/changed.txt"
if [[ -n "$BASE" ]]; then
  if git cat-file -e "$BASE^{commit}" 2>/dev/null; then
    git diff --name-only "$BASE" "$GATE_COMMIT" > "$WORK/changed.txt"
  else
    PLAN_ARGS+=(--unreachable)
  fi
fi
[[ "${G10_FORCE:-0}" == "1" ]] && PLAN_ARGS+=(--force)
node scripts/g10.js plan "${PLAN_ARGS[@]}" > "$WORK/plan.json"
cat "$WORK/plan.json"
SKIP_G7_FLAG=0; [[ "${G10_SKIP_G7:-0}" == "1" ]] && SKIP_G7_FLAG=1
report() { node scripts/g10.js report --plan "$WORK/plan.json" --fault-rate "$FAULT" --skip-g7 "$SKIP_G7_FLAG" --image "${IMAGE:-}" --package-sha "$PACKAGE_SHA" --identity "$WORK/identity/identity.json" --started "$STARTED" "$@"; }
# reprovação antes das fases (identidade): respeita G10_EXPECT=fail como o fim do script
fail_early() {
  report || true
  if [[ "$EXPECT" == "fail" ]]; then log "OK (G10_EXPECT=fail): o G10 reprovou ($1), como esperado"; exit 0; fi
  echo "::error::G10: $1" >&2; exit 1
}

# ---------------------------------------------------------------- 1. imagem e cluster
IMAGE="${G10_IMAGE:-}"
LOCAL_IMAGE=0
# correção 9: o commit que a imagem precisa responder vem do CI (GATE_COMMIT = github.sha), nunca da imagem
IDENTITY_COMMIT="$GATE_COMMIT"
if [[ -z "$IMAGE" && "${G10_IMAGE_FROM:-}" == "env" && -n "$LAST" ]]; then
  IMAGE="$(git show "$LAST:promotion.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).image||""))')"
  # imagem de outro build (a da promoção): o esperado é o source_commit do promotion.json ASSINADO pelo release
  IDENTITY_COMMIT="$BASE"
  log "imagem da promoção atual ($LAST): $IMAGE (identidade esperada: source_commit $BASE)"
fi
if [[ -z "$IMAGE" ]]; then
  IMAGE="ghcr.io/thallesdaniell/esteira-agentica:g10-local"
  LOCAL_IMAGE=1
  log "construindo a imagem local $IMAGE"
  docker build --quiet -t "$IMAGE" --build-arg "GIT_SHA=$GATE_COMMIT" . >/dev/null
fi

# ---------------------------------------------------------------- 1b. identidade do build (correção 9)
if [[ -n "${GITHUB_TOKEN:-}" && "$LOCAL_IMAGE" != "1" ]]; then echo "$GITHUB_TOKEN" | docker login ghcr.io -u "${GHCR_USER:-x}" --password-stdin >/dev/null 2>&1 || true; fi
# correção 10 (revalidação 9, 70c85c6): o contrato da imagem também é conferido aqui, no
# artefato que o G10 roda (o job imagem já confere o publicado; aqui cobre G10_IMAGE_FROM=env e local)
if ! node scripts/image-contract.js --image "$IMAGE" --sha "$(git rev-parse "$IDENTITY_COMMIT^{commit}")" --source "$([[ "$LOCAL_IMAGE" == 1 ]] && echo local || echo registry)" --out "$REPORT_DIR/g10-image-contract.json"; then
  fail_early "contrato da imagem: o Env de $IMAGE diverge de policy/data/image.json (NODE_ENV=production, GIT_SHA = commit do release); promote pulado"
fi
log "identidade do build: $IMAGE precisa responder commit ${IDENTITY_COMMIT} (sondas: candidata, outro-build; recusas: vazio, unknown, dev-invalido)"
ID_T0=$(date +%s)
if ! "$ROOT/scripts/identity.sh" "$IMAGE" "$IDENTITY_COMMIT" "$WORK/identity"; then
  [[ -f "$WORK/identity/identity.json" ]] && cp "$WORK/identity/identity.json" "$REPORT_DIR/g10-identity.json"
  fail_early "identidade do build: a imagem candidata não responde a identidade do release (ou a checagem não barrou as negativas); promote pulado"
fi
cp "$WORK/identity/identity.json" "$REPORT_DIR/g10-identity.json"
log "identidade do build OK em $(( $(date +%s) - ID_T0 )) s"

# ---------------------------------------------------------------- loadgen (medidor externo)
LOADGEN_CANON="$(node -e 'console.log(require("./scripts/lib/g9-canonical").loadCanonical().loadgen.image)')"
LOADGEN_SOURCE="$(node -e 'console.log(require("./scripts/lib/g9-canonical").loadCanonical().loadgen.source_sha256)')"
LOADGEN_IMAGE="${G10_LOADGEN_IMAGE:-}"
if [[ -n "$LOADGEN_IMAGE" && "${GITHUB_ACTIONS:-}" == "true" ]]; then
  echo "::error::G10_LOADGEN_IMAGE não é aceito no Actions: o medidor externo é o digest do canônico ($LOADGEN_CANON)" >&2; report; exit 1
fi
if [[ -z "$LOADGEN_IMAGE" && "$LOCAL_IMAGE" == "1" ]]; then
  LOADGEN_IMAGE="ghcr.io/thallesdaniell/esteira-agentica-loadgen:g10-local"
  log "construindo o loadgen local $LOADGEN_IMAGE (fonte $LOADGEN_SOURCE)"
  docker build --quiet -t "$LOADGEN_IMAGE" --build-arg "LOADGEN_SOURCE=$LOADGEN_SOURCE" loadgen/ >/dev/null
fi
if [[ -z "$LOADGEN_IMAGE" ]]; then
  # o medidor que vai ao cluster é o do canônico; o rótulo prova de que fonte ele veio
  if [[ -n "${GITHUB_TOKEN:-}" ]]; then echo "$GITHUB_TOKEN" | docker login ghcr.io -u "${GHCR_USER:-x}" --password-stdin >/dev/null 2>&1 || true; fi
  LABEL="$(docker buildx imagetools inspect "$LOADGEN_CANON" --format '{{ index .Image.Config.Labels "esteira.loadgen.source" }}' 2>/dev/null || true)"
  if [[ "$LABEL" != "$LOADGEN_SOURCE" ]]; then
    echo "::error::G10: imagem do loadgen $LOADGEN_CANON com rótulo esteira.loadgen.source='${LABEL:-<inacessível>}', esperado $LOADGEN_SOURCE (policy/data/g9.json)" >&2; report; exit 1
  fi
  log "loadgen: $LOADGEN_CANON (fonte $LABEL = canônico)"
else
  log "AVISO: loadgen LOCAL $LOADGEN_IMAGE no lugar de $LOADGEN_CANON (só fora do Actions)"
fi

if [[ "$SKIP_G7_FLAG" == "1" ]]; then
  log "AVISO: G10_SKIP_G7=1: a configuração NÃO passa pelo G7 antes de instalar (defesa em profundidade)"
fi
kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME" || CREATED_CLUSTER=1
SKIP_ARGOCD=1 SKIP_APP=1 SKIP_POLICY_CHECK="$SKIP_G7_FLAG" "$ROOT/scripts/bootstrap.sh"
CREATED_CLUSTER=1
if [[ "$LOCAL_IMAGE" == "1" ]]; then kind load docker-image "$IMAGE" --name "$CLUSTER_NAME" >/dev/null; fi
if [[ -n "$LOADGEN_IMAGE" ]]; then kind load docker-image "$LOADGEN_IMAGE" --name "$CLUSTER_NAME" >/dev/null; fi
ROLLOUTS_VERSION="$(helm -n argo-rollouts list -o json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log((JSON.parse(s)[0]||{}).app_version||"")}catch{console.log("")}})')"
export ROLLOUTS_VERSION

apply_phase() { # apply_phase <fault_rate> <fase> [fault_status] [fault_body]
  log "aplicando o pacote $PACKAGE_SHA (fase $2, FAULT_RATE=$1${3:+, FAULT_STATUS=$3}${4:+, FAULT_BODY=$4})"
  node scripts/g10.js render --dir "$WORK/render/deploy" --image "$IMAGE" --loadgen-image "$LOADGEN_IMAGE" --fault "$1" --fault-status "${3:-}" --fault-body "${4:-}" --phase "$2" --out "$WORK/$2.json"
  kubectl apply -n "$NS" -f "$WORK/$2.json" >/dev/null
}
rget() { kc get rollout web -o jsonpath="$1" 2>/dev/null || true; }

# correção 6: integridade das séries de evidência. Consulta o Prometheus pelo proxy
# do API server (sem port-forward) e registra no log TODAS as séries loadgen_* com
# job/pod: só o job "loadgen" e pods loadgen-* podem aparecer (1bad280 publicava
# loadgen_requests_total pelo pod do app). Série forjada reprova o G10.
promq() {
  local q; q="$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$1")"
  kubectl get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:80/proxy/api/v1/query?query=$q"
}
series_check() { # series_check <fase>
  local q; q="$(node -e 'console.log(require("./scripts/lib/g10").SERIES_QUERY)')"
  promq "$q" > "$WORK/prom-series-$1.json" 2>/dev/null || echo '{}' > "$WORK/prom-series-$1.json"
  node scripts/g10.js series --prom "$WORK/prom-series-$1.json" --phase "$1" --out "$WORK/series-$1.json"
  cp "$WORK/series-$1.json" "$REPORT_DIR/g10-series-$1.json"
}

dump() {
  log "diagnóstico"
  kc get rollout,rs,pods,analysisrun -o wide || true
  kc describe rollout web | tail -30 || true
}

# ---------------------------------------------------------------- 2. versão estável
log "fase estável: pacote do candidato com FAULT_RATE=0"
apply_phase 0 estavel
deadline=$(( $(date +%s) + 300 ))
# Healthy E todas as réplicas disponíveis (logo depois do apply o status ainda pode ser o antigo)
until [[ "$(rget '{.status.phase}')" == "Healthy" && -n "$(rget '{.status.stableRS}')" && "$(rget '{.status.availableReplicas}')" == "$(rget '{.spec.replicas}')" ]]; do
  (( $(date +%s) < deadline )) || { dump; echo "::error::G10: a versão estável não ficou Healthy em 300 s" >&2; report; exit 1; }
  sleep 5
done
kc rollout status deploy/loadgen --timeout=120s >/dev/null 2>&1 || true
STABLE="$(rget '{.status.stableRS}')"
log "estável: ReplicaSet $STABLE"
# correção 9: a mesma identidade num pod do cluster (proxy do API server), com o env do pacote aplicado
ID_POD="$(kc get pods -l "app=web,rollouts-pod-template-hash=$STABLE" -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
kubectl get --raw "/api/v1/namespaces/$NS/pods/${ID_POD:-sem-pod}:8080/proxy/" > "$WORK/identity/cluster.body" 2>/dev/null || : > "$WORK/identity/cluster.body"
EXP_VERSION="$(node -e 'console.log(require(process.argv[1]).expected.version)' "$WORK/identity/identity.json")"
node scripts/identity.js check --body-file "$WORK/identity/cluster.body" --error "pod ${ID_POD:-<nenhum>} sem resposta pelo proxy" \
  --expect-commit "$(git rev-parse "$IDENTITY_COMMIT^{commit}")" --expect-version "$EXP_VERSION" --name cluster-estavel --expect pass --out "$WORK/identity/identity-cluster-estavel.json" || true
if ! node scripts/identity.js probes --out "$WORK/identity/identity.json" "$WORK/identity"/identity-{candidata,outro-build,vazio,unknown,dev-invalido,cluster-estavel}.json; then
  cp "$WORK/identity/identity.json" "$REPORT_DIR/g10-identity.json"; dump
  fail_early "identidade do build no cluster: o pod $ID_POD não responde a identidade do release"
fi
cp "$WORK/identity/identity.json" "$REPORT_DIR/g10-identity.json"

# ---------------------------------------------------------------- canary
# run_canary <fault_rate> <fase> <timeout> [fault_status] [fault_body]: grava $WORK/<fase>-result.json
run_canary() {
  local fault="$1" phase="$2" timeout="$3" fstatus="${4:-}" fbody="${5:-}" since outcome="" rolled=0
  local stable_before; stable_before="$(rget '{.status.stableRS}')"
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  log "fase $phase: canary com FAULT_RATE=$fault${fstatus:+ FAULT_STATUS=$fstatus}${fbody:+ FAULT_BODY=$fbody} (estável $stable_before; até ${timeout}s)"
  apply_phase "$fault" "$phase" "$fstatus" "$fbody"
  sleep 3
  local deadline=$(( $(date +%s) + timeout ))
  while (( $(date +%s) < deadline )); do
    local cur stable ph ab step
    cur="$(rget '{.status.currentPodHash}')"; stable="$(rget '{.status.stableRS}')"
    ph="$(rget '{.status.phase}')"; ab="$(rget '{.status.abort}')"; step="$(rget '{.status.currentStepIndex}')"
    echo "  [$(date -u +%H:%M:%S)] phase=$ph passo=$step estável=$stable canary=$cur abort=${ab:-false}"
    if [[ "$ab" == "true" ]]; then outcome=aborted; break; fi
    if [[ "$cur" != "$stable_before" && "$stable" == "$cur" && "$ph" == "Healthy" ]]; then outcome=promoted; break; fi
    sleep 5
  done
  [[ -z "$outcome" ]] && { outcome=timeout; dump; }
  if [[ "$outcome" == "aborted" ]]; then
    for _ in $(seq 1 90); do
      read -r restored _ab ready others < <(kc get rollout,rs -l app=web -o json | node scripts/rollback-times.js --stable "$stable_before")
      echo "  [$(date -u +%H:%M:%S)] rollback: estável prontas=$ready réplicas fora da estável=$others"
      if [[ "$restored" == "1" ]]; then rolled=1; break; fi
      sleep 2
    done
  fi
  series_check "$phase"
  kc get analysisrun -o json > "$WORK/runs-$phase.json"
  cp "$WORK/runs-$phase.json" "$REPORT_DIR/g10-analysisruns-$phase.json"
  node scripts/g10.js phase --phase "$phase" --runs "$WORK/runs-$phase.json" --since "$since" --outcome "$outcome" --rolled-back "$rolled" --out "$WORK/$phase-result.json"
  cp "$WORK/$phase-result.json" "$REPORT_DIR/g10-$phase.json"
}

# ---------------------------------------------------------------- 3, 3b, 3c e 4
PHASE_T0=$(date +%s)
run_canary "$FAULT" falha "$FAULT_TIMEOUT" 500
PHASE_T1=$(date +%s)
# correção 7: a mesma fase de falha com 4xx (outro canary, a partir da estável restaurada)
run_canary "$FAULT" falha-4xx "$FAULT_TIMEOUT" 404
PHASE_T2=$(date +%s)
# correção 8: 200 com corpo vazio (fora do contrato), outro canary a partir da estável
run_canary "$FAULT" falha-corpo "$FAULT_TIMEOUT" "" empty
PHASE_T3=$(date +%s)
log "duração das faltas: FAULT_STATUS=500 $((PHASE_T1 - PHASE_T0)) s; FAULT_STATUS=404 $((PHASE_T2 - PHASE_T1)) s; FAULT_BODY=empty $((PHASE_T3 - PHASE_T2)) s"
# se a fase com falha ficou presa (ex.: pausa longa), a revisão nova da fase sadia
# substitui o canary em andamento: o Argo Rollouts recomeça a partir da estável
run_canary 0 sadia "$OK_TIMEOUT"

kc get rollout web -o yaml > "$REPORT_DIR/g10-rollout-final.yaml" || true
report --fault "$WORK/falha-result.json" --fault4xx "$WORK/falha-4xx-result.json" --fault-body "$WORK/falha-corpo-result.json" --ok "$WORK/sadia-result.json" --series-fault "$WORK/series-falha.json" --series-fault4xx "$WORK/series-falha-4xx.json" --series-fault-body "$WORK/series-falha-corpo.json" --series-ok "$WORK/series-sadia.json" --contract "$WORK/render/loadgen/contract.json" | tee "$WORK/report.txt"
STATUS="$(node -e 'console.log(require(process.argv[1]).status)' "$REPORT_DIR/G10.json")"
summary "### G10 (prova de comportamento do G9): **$STATUS**$([[ $SKIP_G7_FLAG == 1 ]] && echo ' (G7 desligado: defesa em profundidade)')" "" \
  "$(node -e 'const r=require(process.argv[1]);console.log("- "+r.measured.display);for(const e of r.errors)console.log("- "+e)' "$REPORT_DIR/G10.json")"

if [[ "$EXPECT" == "fail" ]]; then
  [[ "$STATUS" == "fail" ]] && { log "OK (G10_EXPECT=fail): o G10 reprovou a configuração, como esperado"; exit 0; }
  echo "::error::G10_EXPECT=fail, mas o G10 APROVOU a configuração" >&2; exit 1
fi
[[ "$STATUS" == "pass" ]]
