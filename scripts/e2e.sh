#!/usr/bin/env bash
# Teste ponta a ponta no kind: bootstrap + GitOps (Argo CD) + canary (Argo Rollouts).
#
# SCENARIO:
#   smoke    sobe o sandbox em TARGET_REF e verifica que o app fica Healthy.
#   canary   sobe em BASE_REF (versão estável), troca o Argo CD para TARGET_REF
#            e espera o canary 20% -> 50% -> 100% com análise. Espera success.
#   incident sobe em TARGET_REF e publica um commit em incident/<run> com
#            FAULT_RATE alto; espera abort da análise + rollback (failure).
# Variáveis: SCENARIO, TARGET_REF (padrão HEAD), BASE_REF (padrão TARGET^),
#   FAULT_RATE (incident, padrão 0.6), RECORD=1 registra GitHub Deployment e
#   learning-data, GITHUB_TOKEN (ver scripts/bootstrap.sh).
set -euo pipefail

SCENARIO="${SCENARIO:-canary}"
TARGET_REF="${TARGET_REF:-HEAD}"
BASE_REF="${BASE_REF:-}"
FAULT_RATE="${FAULT_RATE:-0.6}"
RECORD="${RECORD:-0}"
NS=sandbox
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPORT_DIR="$ROOT/gates-report"
PLACEHOLDER=0000000000000000000000000000000000000000
mkdir -p "$REPORT_DIR"
cd "$ROOT"

log() { printf '\n==> [%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
kc() { kubectl -n "$NS" "$@"; }

image_of() { git show "$1:deploy/rollout.yaml" | awk '/image: ghcr.io/ {print $2; exit}'; }

git fetch --quiet origin '+refs/heads/*:refs/remotes/origin/*' 2>/dev/null || true
TARGET="$(git rev-parse "$TARGET_REF^{commit}")"
BASE=""
EXPECT=success

case "$SCENARIO" in
  smoke) ;;
  canary)
    BASE="$(git rev-parse "${BASE_REF:-$TARGET^}^{commit}")"
    if [[ "$(image_of "$BASE")" == *"$PLACEHOLDER" ]]; then
      log "base $BASE ainda não tem imagem publicada: primeiro deploy, sem canary"
      BASE=""
    elif git diff --quiet "$BASE" "$TARGET" -- deploy/; then
      log "deploy/ idêntico entre base e alvo: nada a promover, rodando como smoke"
      BASE=""
      SCENARIO=smoke
    fi
    ;;
  incident)
    EXPECT=failure
    BASE="$TARGET"
    BRANCH="incident/${GITHUB_RUN_ID:-local-$(date +%s)}"
    log "criando $BRANCH com FAULT_RATE=$FAULT_RATE sobre $BASE"
    WT="$(mktemp -d)"
    git worktree add --quiet --detach "$WT" "$BASE"
    sed -i.bak "/name: FAULT_RATE/{n;s/value: \".*\"/value: \"$FAULT_RATE\"/;}" "$WT/deploy/rollout.yaml"
    rm -f "$WT/deploy/rollout.yaml.bak"
    grep -A1 'name: FAULT_RATE' "$WT/deploy/rollout.yaml"
    git -C "$WT" -c user.name=esteira-bot -c user.email=esteira-bot@users.noreply.github.com \
      commit --quiet -am "incident: simula FAULT_RATE=$FAULT_RATE (e2e ${GITHUB_RUN_ID:-local})"
    TARGET="$(git -C "$WT" rev-parse HEAD)"
    git -C "$WT" push --quiet origin "HEAD:refs/heads/$BRANCH"
    git worktree remove --force "$WT"
    ;;
  *) echo "SCENARIO inválido: $SCENARIO" >&2; exit 2 ;;
esac

TARGET_IMAGE="$(image_of "$TARGET")"
SOURCE_SHA="${TARGET_IMAGE##*:}"
if [[ "$SOURCE_SHA" == "$PLACEHOLDER" ]]; then
  log "deploy/ em $TARGET ainda aponta para o placeholder (nenhum release publicado): nada a testar"
  exit 0
fi
log "cenário=$SCENARIO base=${BASE:-<nenhuma>} alvo=$TARGET imagem=$TARGET_IMAGE esperado=$EXPECT"

TARGET_REVISION="${BASE:-$TARGET}" "$ROOT/scripts/bootstrap.sh"

wait_synced_healthy() {
  local rev="$1" deadline=$(( $(date +%s) + ${2:-600} ))
  log "aguardando Application sincronizada em ${rev:0:12} e Rollout Healthy"
  while (( $(date +%s) < deadline )); do
    local synced health phase
    synced="$(kubectl -n argocd get application web -o jsonpath='{.status.sync.status}/{.status.sync.revision}' 2>/dev/null || true)"
    health="$(kubectl -n argocd get application web -o jsonpath='{.status.health.status}' 2>/dev/null || true)"
    phase="$(kc get rollout web -o jsonpath='{.status.phase}' 2>/dev/null || true)"
    echo "  app=$synced health=$health rollout=$phase"
    if [[ "$synced" == "Synced/$rev" && "$phase" == "Healthy" ]]; then return 0; fi
    sleep 10
  done
  return 1
}

dump() {
  log "diagnóstico"
  kubectl -n argocd get application web -o yaml | sed -n '/^status:/,$p' | head -80 || true
  kc get rollout,rs,pods,analysisrun -o wide || true
  kc describe rollout web | tail -40 || true
  kubectl get events -n "$NS" --sort-by=.lastTimestamp | tail -30 || true
}

app_version() {
  kubectl get --raw "/api/v1/namespaces/$NS/services/web:80/proxy/" 2>/dev/null || echo '{}'
}

if ! wait_synced_healthy "${BASE:-$TARGET}" 900; then dump; exit 1; fi
log "versão servida: $(app_version)"

if [[ -z "$BASE" ]]; then
  if [[ "$RECORD" == "1" && "$SCENARIO" == "canary" ]]; then
    # primeiro deploy (sem versão anterior): registra direto como success
    DEP_ID="$(node scripts/record-deployment.js start --sha "$SOURCE_SHA" --image "$TARGET_IMAGE" --deploy-commit "$TARGET" --description "primeiro deploy ${SOURCE_SHA:0:7}")"
    node scripts/record-deployment.js finish --id "$DEP_ID" --state success --description "primeiro deploy: Healthy (sem canary)"
    node scripts/learning-append.js deploy --status success --commit "$SOURCE_SHA" --deployment-id "$DEP_ID" --image "$TARGET_IMAGE" || echo "aviso: learning-data indisponível"
  fi
  log "smoke OK"
  exit 0
fi

STABLE_HASH="$(kc get rollout web -o jsonpath='{.status.stableRS}')"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
DEP_ID=""
if [[ "$RECORD" == "1" ]]; then
  DEP_ID="$(node scripts/record-deployment.js start --sha "$SOURCE_SHA" --image "$TARGET_IMAGE" --deploy-commit "$TARGET" --description "$SCENARIO ${TARGET:0:7}")"
  log "GitHub Deployment $DEP_ID criado (in_progress)"
fi

log "Argo CD passa a acompanhar ${TARGET:0:12} (equivale ao auto-sync após o commit do release)"
kubectl -n argocd patch application web --type merge -p "{\"spec\":{\"source\":{\"targetRevision\":\"$TARGET\"}}}"

OUTCOME=""
deadline=$(( $(date +%s) + 900 ))
while (( $(date +%s) < deadline )); do
  cur="$(kc get rollout web -o jsonpath='{.status.currentPodHash}')"
  stable="$(kc get rollout web -o jsonpath='{.status.stableRS}')"
  phase="$(kc get rollout web -o jsonpath='{.status.phase}')"
  abort="$(kc get rollout web -o jsonpath='{.status.abort}')"
  step="$(kc get rollout web -o jsonpath='{.status.currentStepIndex}')"
  ready_canary="$(kc get rs -l "rollouts-pod-template-hash=$cur" -o jsonpath='{.items[0].status.readyReplicas}' 2>/dev/null || true)"
  echo "  [$(date -u +%H:%M:%S)] phase=$phase passo=$step pods-canary-prontos=${ready_canary:-0}/5 estável=$stable canary=$cur abort=${abort:-false}"
  if [[ "$abort" == "true" ]]; then OUTCOME=failure; break; fi
  if [[ "$cur" != "$STABLE_HASH" && "$stable" == "$cur" && "$phase" == "Healthy" ]]; then OUTCOME=success; break; fi
  sleep 5
done
[[ -z "$OUTCOME" ]] && { dump; OUTCOME=failure; echo "timeout aguardando o canary" >&2; }

if [[ "$OUTCOME" == "failure" ]]; then
  log "canary abortado: verificando rollback automático para $STABLE_HASH"
  for _ in $(seq 1 36); do
    stable="$(kc get rollout web -o jsonpath='{.status.stableRS}')"
    ready="$(kc get rs -l "rollouts-pod-template-hash=$STABLE_HASH" -o jsonpath='{.items[0].status.readyReplicas}')"
    canary_replicas="$(kc get rs -l "app=web" -o json | node -e '
      const rs = JSON.parse(require("fs").readFileSync(0)).items;
      const h = process.argv[1];
      console.log(rs.filter(r => r.metadata.labels["rollouts-pod-template-hash"] !== h).reduce((n, r) => n + (r.status.replicas || 0), 0));' "$STABLE_HASH")"
    echo "  estável=$stable prontos=$ready réplicas fora da estável=$canary_replicas"
    if [[ "$stable" == "$STABLE_HASH" && "${ready:-0}" -ge 5 && "$canary_replicas" == "0" ]]; then ROLLED_BACK=1; break; fi
    sleep 5
  done
  [[ "${ROLLED_BACK:-0}" == "1" ]] && log "rollback concluído: 100% na versão estável" || { dump; echo "rollback NÃO confirmado" >&2; }
fi

log "versão servida agora: $(app_version)"
kc get analysisrun -o json > "$REPORT_DIR/analysisruns.json"
kc get rollout web -o yaml > "$REPORT_DIR/rollout-final.yaml"
G9_OUT="$(node scripts/g9-report.js --runs "$REPORT_DIR/analysisruns.json" --outcome "$OUTCOME" --since "$STARTED_AT")"
echo "$G9_OUT"
G9_VALUE="$(echo "$G9_OUT" | sed -n 's/^G9_VALUE=//p')"
# mensagem estável para a assinatura do erro: só as métricas que falharam (sem valores medidos)
G9_ERRORS="$(node -e 'const r=require(process.argv[1]); console.log((r.errors||[]).join("\n"))' "$REPORT_DIR/G9.json")"

if [[ "$OUTCOME" == "success" ]]; then
  DESC="canary 20/50/100 aprovado pela análise (erro máx. ${G9_VALUE:-?})"
  LEARN=success
else
  DESC="rollback: análise do canary falhou (erro máx. ${G9_VALUE:-?}); estável ${STABLE_HASH}"
  LEARN=rollback
fi

if [[ "$RECORD" == "1" ]]; then
  node scripts/record-deployment.js finish --id "$DEP_ID" --state "$OUTCOME" --description "$DESC"
  node scripts/learning-append.js gates --dir "$REPORT_DIR" || echo "aviso: learning-data indisponível"
  node scripts/learning-append.js deploy --status "$LEARN" --commit "$SOURCE_SHA" --value "${G9_VALUE}" \
    --message "$([[ $LEARN == success ]] || echo "rollback G9: $G9_ERRORS")" --deployment-id "$DEP_ID" --image "$TARGET_IMAGE" \
    || echo "aviso: learning-data indisponível"
fi

if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo "### E2E ($SCENARIO): desfecho \`$OUTCOME\` (esperado \`$EXPECT\`)"
    echo
    echo "- alvo: \`$TARGET\` (imagem \`$TARGET_IMAGE\`)"
    echo "- base estável: \`${BASE}\` (ReplicaSet \`$STABLE_HASH\`)"
    echo "- G9: $DESC"
    [[ -n "$DEP_ID" ]] && echo "- GitHub Deployment: $DEP_ID ($OUTCOME)"
  } >> "$GITHUB_STEP_SUMMARY"
fi

log "desfecho=$OUTCOME esperado=$EXPECT"
if [[ "$OUTCOME" == "failure" && "${ROLLED_BACK:-0}" != "1" ]]; then
  echo "falha sem rollback confirmado" >&2
  exit 1
fi
[[ "$OUTCOME" == "$EXPECT" ]]
