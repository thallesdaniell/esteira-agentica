#!/usr/bin/env bash
# G10: prova de COMPORTAMENTO do G9 (bloqueia no release, antes do promote).
#
# O G7 confere a FORMA da configuração (igualdade estrita com o canônico). O G10
# prova que ela FUNCIONA, num kind efêmero com a configuração CANDIDATA (o
# commit em avaliação):
#   0. decide se roda: só quando o diff desde a última promoção assinada em
#      env/sandbox (promotion.json -> source_commit) toca deploy/, cluster/,
#      argocd/, policy/ ou o instalador. Mudança só de código do app: G10 skip.
#   1. scripts/bootstrap.sh com SKIP_ARGOCD=1: kind + Argo Rollouts + Prometheus
#      com os values de cluster/ do candidato (check-argocd.sh confere antes);
#   2. aplica o PACOTE renderizado do candidato (scripts/render.js: só os 4
#      manifestos da lista branca, da árvore do git; o mesmo que o G7 validou e o
#      promote grava, mesmo checksum; só imagem e env trocados) com FAULT_RATE=0:
#      versão estável;
#   3. FAULT_RATE=$G10_FAULT_RATE: o canary PRECISA abortar e voltar à estável;
#   4. FAULT_RATE=0 (nova revisão): o canary PRECISA chegar a 100%.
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
#   G10_FORCE=1      roda mesmo sem mudança de configuração (uso manual/local).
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
report() { node scripts/g10.js report --plan "$WORK/plan.json" --fault-rate "$FAULT" --skip-g7 "$SKIP_G7_FLAG" --image "${IMAGE:-}" --package-sha "$PACKAGE_SHA" --started "$STARTED" "$@"; }

if [[ "$(node -e 'console.log(require(process.argv[1]).run)' "$WORK/plan.json")" != "true" ]]; then
  log "G10 pulado: $(node -e 'console.log(require(process.argv[1]).reason)' "$WORK/plan.json")"
  report
  summary "### G10 (prova de comportamento do G9): pulado" "" "$(node -e 'console.log(require(process.argv[1]).reason)' "$WORK/plan.json")"
  exit 0
fi

# ---------------------------------------------------------------- 1. imagem e cluster
IMAGE="${G10_IMAGE:-}"
LOCAL_IMAGE=0
if [[ -z "$IMAGE" && "${G10_IMAGE_FROM:-}" == "env" && -n "$LAST" ]]; then
  IMAGE="$(git show "$LAST:promotion.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).image||""))')"
  log "imagem da promoção atual ($LAST): $IMAGE"
fi
if [[ -z "$IMAGE" ]]; then
  IMAGE="ghcr.io/thallesdaniell/esteira-agentica:g10-local"
  LOCAL_IMAGE=1
  log "construindo a imagem local $IMAGE"
  docker build --quiet -t "$IMAGE" --build-arg "GIT_SHA=$GATE_COMMIT" . >/dev/null
fi

if [[ "$SKIP_G7_FLAG" == "1" ]]; then
  log "AVISO: G10_SKIP_G7=1: a configuração NÃO passa pelo G7 antes de instalar (defesa em profundidade)"
fi
kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME" || CREATED_CLUSTER=1
SKIP_ARGOCD=1 SKIP_APP=1 SKIP_POLICY_CHECK="$SKIP_G7_FLAG" "$ROOT/scripts/bootstrap.sh"
CREATED_CLUSTER=1
if [[ "$LOCAL_IMAGE" == "1" ]]; then kind load docker-image "$IMAGE" --name "$CLUSTER_NAME" >/dev/null; fi
ROLLOUTS_VERSION="$(helm -n argo-rollouts list -o json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log((JSON.parse(s)[0]||{}).app_version||"")}catch{console.log("")}})')"
export ROLLOUTS_VERSION

apply_phase() { # apply_phase <fault_rate> <fase>
  log "aplicando o pacote $PACKAGE_SHA (fase $2, FAULT_RATE=$1)"
  node scripts/g10.js render --dir "$WORK/render/deploy" --image "$IMAGE" --fault "$1" --phase "$2" --out "$WORK/$2.json"
  kubectl apply -n "$NS" -f "$WORK/$2.json" >/dev/null
}
rget() { kc get rollout web -o jsonpath="$1" 2>/dev/null || true; }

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

# ---------------------------------------------------------------- canary
# run_canary <fault_rate> <fase> <timeout>: grava $WORK/<fase>-result.json
run_canary() {
  local fault="$1" phase="$2" timeout="$3" since outcome="" rolled=0
  local stable_before; stable_before="$(rget '{.status.stableRS}')"
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  log "fase $phase: canary com FAULT_RATE=$fault (estável $stable_before; até ${timeout}s)"
  apply_phase "$fault" "$phase"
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
  kc get analysisrun -o json > "$WORK/runs-$phase.json"
  cp "$WORK/runs-$phase.json" "$REPORT_DIR/g10-analysisruns-$phase.json"
  node scripts/g10.js phase --phase "$phase" --runs "$WORK/runs-$phase.json" --since "$since" --outcome "$outcome" --rolled-back "$rolled" --out "$WORK/$phase-result.json"
  cp "$WORK/$phase-result.json" "$REPORT_DIR/g10-$phase.json"
}

# ---------------------------------------------------------------- 3 e 4
run_canary "$FAULT" falha "$FAULT_TIMEOUT"
# se a fase com falha ficou presa (ex.: pausa longa), a revisão nova da fase sadia
# substitui o canary em andamento: o Argo Rollouts recomeça a partir da estável
run_canary 0 sadia "$OK_TIMEOUT"

kc get rollout web -o yaml > "$REPORT_DIR/g10-rollout-final.yaml" || true
report --fault "$WORK/falha-result.json" --ok "$WORK/sadia-result.json" | tee "$WORK/report.txt"
STATUS="$(node -e 'console.log(require(process.argv[1]).status)' "$REPORT_DIR/G10.json")"
summary "### G10 (prova de comportamento do G9): **$STATUS**$([[ $SKIP_G7_FLAG == 1 ]] && echo ' (G7 desligado: defesa em profundidade)')" "" \
  "$(node -e 'const r=require(process.argv[1]);console.log("- "+r.measured.display);for(const e of r.errors)console.log("- "+e)' "$REPORT_DIR/G10.json")"

if [[ "$EXPECT" == "fail" ]]; then
  [[ "$STATUS" == "fail" ]] && { log "OK (G10_EXPECT=fail): o G10 reprovou a configuração, como esperado"; exit 0; }
  echo "::error::G10_EXPECT=fail, mas o G10 APROVOU a configuração" >&2; exit 1
fi
[[ "$STATUS" == "pass" ]]
