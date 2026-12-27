#!/usr/bin/env bash
# Teste ponta a ponta num kind EFÊMERO: bootstrap + GitOps (Argo CD seguindo o
# branch env/sandbox, só commits assinados pelo release) + canary (Argo Rollouts).
#
# O cluster nasce e morre no job: o "auto-sync" é simulado. O Argo CD sobe
# sincronizado na versão estável (BASE) e o teste troca o targetRevision para o
# branch env/sandbox, que já contém o commit novo do promote. Num cluster
# persistente (README, "cluster persistente local") o Argo CD já está no branch
# e sincroniza sozinho quando o promote faz push.
#
# SCENARIO:
#   smoke     sobe o sandbox em TARGET_REF (padrão env/sandbox) e espera Synced +
#             Healthy. Se a revisão não tiver a assinatura do release, o Argo CD
#             recusa e o teste falha mostrando o erro de verificação.
#             Com EXPECT=refused (teste NEGATIVO) o resultado se inverte: o teste
#             passa quando o Argo CD recusa TARGET_REF por falta da assinatura do
#             release (e nada é aplicado) e falha se a revisão sincronizar.
#   canary    sobe em BASE_REF (padrão: promoção assinada anterior ao alvo), troca o
#             Argo CD para env/sandbox (alvo) e espera 20% -> 50% -> 100% com análise.
#             Correção 9 (285f4c3: a imagem respondia commit "unknown" e foi
#             promovida): ANTES do passo setWeight 100, um pod do canary precisa
#             responder em GET / commit = EXPECT_COMMIT (github.sha do release; sem
#             ele, o source_commit do promotion.json assinado) e version = package.json
#             desse commit (scripts/identity.js). Outro build, identidade inválida
#             ou não confirmada até o passo de 100% = abort do Rollout (rollback) e o
#             e2e reprova: pega o Argo CD servindo imagem diferente da testada no G10.
#   unsigned  TESTE DE BLOQUEIO: com o Argo CD num branch descartável
#             (e2e-unsigned/<run>-a<tentativa>) que nasce no topo assinado de env/sandbox,
#             faz push direto (fast-forward) de um commit SEM assinatura (Rollout sem
#             limits, o cenário do QA) e prova que ele não sincroniza e que o Argo CD
#             mostra o erro de verificação. Depois apaga o branch. Não escreve em
#             env/sandbox: o ruleset (correção 12) não deixa devolver o branch com force
#             push. A regra testada é a mesma: signatureKeys vale para o AppProject inteiro.
#   incident  publica incident/<run>-a<tentativa> = promoção atual + FAULT_RATE alto, assinado com
#             uma chave EFÊMERA confiável só neste cluster (a chave do release só
#             assina promoções aprovadas); espera abort da análise + rollback.
# Concorrência com o promote: incident usa o mesmo grupo de concurrency do job
# promote (env-sandbox, ver e2e-cluster.yml/release.yml), e nos demais cenários
# o teste confere o topo de env/sandbox logo antes de esperar a sincronização:
# se um promote andou o branch durante o setup (run 50337947540 esperou 15 min
# por 5c07e30 enquanto o Argo CD já estava em 11855f8), segue o topo novo se
# for assinado pelo release ou falha na hora com a causa.
# E2E_PHASE (correção 15): o workflow roda o canary em dois passos, para a API do Actions dizer se
#   a falha veio antes ou depois de a imagem nova chegar ao cluster (policy/data/dora-steps.json):
#   base    cluster, Argo CD e a versão estável (BASE) Healthy; sem BASE (primeiro deploy), só o
#           cluster, sem a Application. Guarda alvo e base em $E2E_STATE.
#   deploy  continua do $E2E_STATE no mesmo cluster: troca o targetRevision para o alvo.
#   all     (padrão) tudo num passo só.
# Variáveis: SCENARIO, EXPECT (success|refused; refused só com smoke), TARGET_REF,
#   BASE_REF, EXPECT_COMMIT (SHA do release; canary), FAULT_RATE (0.6), RECORD=1 (GitHub
#   Deployment + learning-data + base de eventos), ENV_BRANCH (env/sandbox), GITHUB_TOKEN (ver bootstrap.sh),
#   EVENTS_URL/EVENTS_TOKEN (base de eventos, docs/events.md; sem elas os eventos ficam em
#   events-pending/*.ndjson para reenvio), EVENTS_SIMULATED (ligada sozinha no incident, em
#   alvo incident/<run> e com FAULT_RATE != 0 no alvo: eventos com simulated=true),
#   RELEASE_PUBKEY_FILE / ALLOW_TEST_KEY (teste local com chave própria).
set -euo pipefail

SCENARIO="${SCENARIO:-canary}"
EXPECT_INPUT="${EXPECT:-success}"
ENV_BRANCH="${ENV_BRANCH:-env/sandbox}"
TARGET_REF="${TARGET_REF:-}"
BASE_REF="${BASE_REF:-}"
FAULT_RATE="${FAULT_RATE:-0.6}"
EXPECT_COMMIT="${EXPECT_COMMIT:-}"
RECORD="${RECORD:-0}"
E2E_PHASE="${E2E_PHASE:-all}"
E2E_STATE="${E2E_STATE:-${RUNNER_TEMP:-/tmp}/e2e-base.env}"
NS=sandbox
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPORT_DIR="$ROOT/gates-report"
RELEASE_PUBKEY_FILE="${RELEASE_PUBKEY_FILE:-$ROOT/argocd/release-signing-key.asc}"
export RELEASE_PUBKEY_FILE
mkdir -p "$REPORT_DIR"
cd "$ROOT"
case "$EXPECT_INPUT" in success|refused) ;; *) echo "EXPECT inválido: $EXPECT_INPUT (success|refused)" >&2; exit 2 ;; esac
if [[ "$EXPECT_INPUT" == refused && "$SCENARIO" != smoke ]]; then
  echo "EXPECT=refused só vale para SCENARIO=smoke (unsigned já é um teste de recusa)" >&2; exit 2
fi
case "$E2E_PHASE" in all|base|deploy) ;; *) echo "E2E_PHASE inválida: $E2E_PHASE (all|base|deploy)" >&2; exit 2 ;; esac
if [[ "$E2E_PHASE" != all && "$SCENARIO" != canary ]]; then echo "E2E_PHASE=$E2E_PHASE só vale para SCENARIO=canary" >&2; exit 2; fi
if [[ "$E2E_PHASE" == deploy ]]; then
  # o alvo e a base são os que a fase base resolveu, mesmo que env/sandbox tenha andado
  read -r TARGET_REF BASE_REF < "$E2E_STATE" || { echo "sem $E2E_STATE: rode antes E2E_PHASE=base" >&2; exit 2; }
fi
# argocd/ conferido com a política do G7 antes de qualquer push ou instalação
"$ROOT/scripts/check-argocd.sh"

log() { printf '\n==> [%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
kc() { kubectl -n "$NS" "$@"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
summary() { [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && printf '%s\n' "$@" >> "$GITHUB_STEP_SUMMARY"; return 0; }
# base de eventos: nunca derruba o e2e (emit-event.js sai com 0 e guarda NDJSON se a base falhar)
emit() { [[ "$RECORD" == "1" ]] || return 0; node "$ROOT/scripts/emit-event.js" "$@" || echo "aviso: emit-event $1 falhou (ignorado)"; }
G=(git -c gpg.format=openpgp -c gpg.program=gpg -c user.name=esteira-e2e -c user.email=esteira-bot@users.noreply.github.com)

# keyring só com a chave pública do release: verify-commit = "assinado pelo release"
VERIFY_HOME="$(mktemp -d)"; chmod 700 "$VERIFY_HOME"
EPH_HOME=""; WT=""; UNSIGNED_BRANCH=""
cleanup() {
  if [[ -n "$UNSIGNED_BRANCH" ]]; then
    git push --quiet origin --delete "refs/heads/$UNSIGNED_BRANCH" || echo "AVISO: não apaguei $UNSIGNED_BRANCH (descartável; pode apagar à mão)" >&2
  fi
  GNUPGHOME="$VERIFY_HOME" gpgconf --kill gpg-agent >/dev/null 2>&1 || true
  [[ -n "$EPH_HOME" ]] && { GNUPGHOME="$EPH_HOME" gpgconf --kill gpg-agent >/dev/null 2>&1 || true; rm -rf "$EPH_HOME"; }
  [[ -n "$WT" ]] && git worktree remove --force "$WT" >/dev/null 2>&1 || true
  rm -rf "$VERIFY_HOME"
}
trap cleanup EXIT
GNUPGHOME="$VERIFY_HOME" gpg --batch --quiet --import "$RELEASE_PUBKEY_FILE" 2>/dev/null
release_signed() { GNUPGHOME="$VERIFY_HOME" "${G[@]}" verify-commit "$1" >/dev/null 2>&1; }
last_signed() {
  local c
  for c in $(git rev-list --first-parent --max-count=50 "$1" 2>/dev/null); do
    if release_signed "$c"; then echo "$c"; return 0; fi
  done
  return 0
}
promo() { # promo <commit> <campo>: lê promotion.json do commit de promoção ("" se não houver)
  { git show "$1:promotion.json" 2>/dev/null || true; } | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s)[process.argv[1]]??"")}catch{console.log("")}})' "$2"
}
resolve() { # branch do remoto ou SHA
  if git rev-parse --verify --quiet "refs/remotes/origin/$1" >/dev/null; then git rev-parse "refs/remotes/origin/$1"; else git rev-parse "$1^{commit}"; fi
}
fresh_env_head() { # topo de env/sandbox no remoto AGORA (não o do fetch do início)
  git fetch --quiet origin "+refs/heads/$ENV_BRANCH:refs/remotes/origin/$ENV_BRANCH" 2>/dev/null || true
  git rev-parse "refs/remotes/origin/$ENV_BRANCH"
}

git fetch --quiet origin '+refs/heads/*:refs/remotes/origin/*' 2>/dev/null || true
if ! git rev-parse --verify --quiet "refs/remotes/origin/$ENV_BRANCH" >/dev/null && [[ -z "$TARGET_REF" || "$TARGET_REF" == "$ENV_BRANCH" ]]; then
  log "$ENV_BRANCH ainda não existe (nenhum release promovido): nada a testar"
  summary "### E2E ($SCENARIO): \`$ENV_BRANCH\` ainda não existe; nada a testar"
  exit 0
fi
BASE=""
EXPECT=success
[[ "$EXPECT_INPUT" == refused ]] && EXPECT=refused
# um nome por TENTATIVA: num re-run o push no branch da tentativa anterior não seria fast-forward
RUN_TAG="${GITHUB_RUN_ID:-local-$(date +%s)}-a${GITHUB_RUN_ATTEMPT:-1}"
ARGO_REVISION=""   # o que vai no spec.source.targetRevision depois da base

case "$SCENARIO" in
  smoke)
    TARGET_REF="${TARGET_REF:-$ENV_BRANCH}"
    TARGET="$(resolve "$TARGET_REF")"
    ;;
  canary)
    TARGET_REF="${TARGET_REF:-$ENV_BRANCH}"
    TARGET="$(resolve "$TARGET_REF")"
    BASE="${BASE_REF:+$(resolve "$BASE_REF")}"
    [[ -z "$BASE" ]] && BASE="$(last_signed "$TARGET^")"
    if [[ -z "$BASE" ]]; then
      log "nenhuma promoção assinada anterior a ${TARGET:0:12}: primeiro deploy, sem canary"
    elif [[ "$(git rev-parse "$BASE:deploy")" == "$(git rev-parse "$TARGET:deploy")" ]]; then
      log "deploy/ idêntico entre base e alvo: nada a promover, rodando como smoke"
      BASE=""; SCENARIO=smoke
    fi
    ;;
  unsigned)
    TARGET="$(resolve "$ENV_BRANCH")"
    release_signed "$TARGET" || { echo "::error::$ENV_BRANCH (${TARGET:0:12}) não está assinado pelo release; rode um release antes" >&2; exit 1; }
    TARGET_REF="$ENV_BRANCH"
    UNSIGNED_BRANCH="e2e-unsigned/$RUN_TAG"
    log "criando o branch descartável $UNSIGNED_BRANCH no topo assinado ${TARGET:0:12}"
    git push --quiet origin "$TARGET:refs/heads/$UNSIGNED_BRANCH"
    ;;
  incident)
    EXPECT=failure
    BASE="$(last_signed "$(resolve "${TARGET_REF:-$ENV_BRANCH}")")"
    [[ -n "$BASE" ]] || { echo "::error::nenhuma promoção assinada em $ENV_BRANCH" >&2; exit 1; }
    BRANCH="incident/$RUN_TAG"
    EPH_HOME="$(mktemp -d)"; chmod 700 "$EPH_HOME"
    GNUPGHOME="$EPH_HOME" gpg --batch --quiet --passphrase '' --quick-gen-key "esteira-e2e-incident (efêmera) <esteira-bot@users.noreply.github.com>" ed25519 sign 1d 2>/dev/null
    EPH_FPR="$(GNUPGHOME="$EPH_HOME" gpg --batch --with-colons --list-secret-keys | awk -F: '/^fpr/ {print $10; exit}')"
    GNUPGHOME="$EPH_HOME" gpg --batch --armor --export "$EPH_FPR" > "$REPORT_DIR/incident-ephemeral-key.asc"
    export EXTRA_GPG_KEY_FILE="$REPORT_DIR/incident-ephemeral-key.asc"
    log "criando $BRANCH: $BASE + FAULT_RATE=$FAULT_RATE, assinado com a chave efêmera $EPH_FPR"
    WT="$(mktemp -d)"
    git worktree add --quiet --detach "$WT" "$BASE"
    sed -i.bak "/name: FAULT_RATE/{n;s/value: \".*\"/value: \"$FAULT_RATE\"/;}" "$WT/deploy/rollout.yaml"
    rm -f "$WT/deploy/rollout.yaml.bak"
    grep -A1 'name: FAULT_RATE' "$WT/deploy/rollout.yaml"
    GNUPGHOME="$EPH_HOME" "${G[@]}" -C "$WT" commit --quiet "-S$EPH_FPR" -am "incident: simula FAULT_RATE=$FAULT_RATE (e2e ${GITHUB_RUN_ID:-local})"
    TARGET="$(git -C "$WT" rev-parse HEAD)"
    git -C "$WT" push --quiet origin "HEAD:refs/heads/$BRANCH"
    git worktree remove --force "$WT"; WT=""
    ;;
  *) echo "SCENARIO inválido: $SCENARIO" >&2; exit 2 ;;
esac

# Falha injetada de propósito (cenário incident, alvo incident/<run> ou FAULT_RATE != 0 no alvo):
# todos os eventos deste run levam simulated=true (docs/events.md); o DORA separa real de simulado.
TARGET_FAULT_RATE="$(git show "$TARGET:deploy/rollout.yaml" 2>/dev/null | awk '/name: FAULT_RATE/{getline; gsub(/[^0-9.]/, "", $0); print; exit}')"
if [[ "$SCENARIO" == "incident" || "${TARGET_REF:-}" == incident/* || "${TARGET_REF:-}" == */incident/* ]] \
  || awk -v r="${TARGET_FAULT_RATE:-0}" 'BEGIN{exit !(r+0 > 0)}'; then
  export EVENTS_SIMULATED=1
  log "eventos marcados como simulados (cenário=$SCENARIO, alvo=${TARGET_REF:-$TARGET}, FAULT_RATE=${TARGET_FAULT_RATE:-0})"
fi

# código-fonte (main) e imagem vêm do promotion.json do commit de ambiente
SOURCE_SHA="$(promo "${TARGET}" source_commit)"; [[ -z "$SOURCE_SHA" && -n "$BASE" ]] && SOURCE_SHA="$(promo "$BASE" source_commit)"
TARGET_IMAGE="$(promo "${TARGET}" image)"; [[ -z "$TARGET_IMAGE" && -n "$BASE" ]] && TARGET_IMAGE="$(promo "$BASE" image)"
export GATE_SOURCE_COMMIT="$SOURCE_SHA" GATE_DEPLOY_COMMIT="$TARGET"
log "cenário=$SCENARIO base=${BASE:-<nenhuma>} alvo=$TARGET código=${SOURCE_SHA:-?} imagem=${TARGET_IMAGE:-?} esperado=$EXPECT"
if release_signed "$TARGET"; then
  log "alvo ${TARGET:0:12}: assinado pela chave do release"
  if [[ "$EXPECT" == refused ]]; then
    echo "::error::expect=refused, mas ${TARGET:0:12} ($TARGET_REF) TEM a assinatura do release: o Argo CD não vai recusar. Use um ref sem a assinatura (ex.: um commit da main)" >&2
    exit 1
  fi
else log "alvo ${TARGET:0:12}: SEM a assinatura do release (o Argo CD deve recusar$([[ $SCENARIO == incident ]] && echo '; incident usa a chave efêmera'))"; fi

if [[ -n "$BASE" ]]; then FIRST_REVISION="$BASE"
elif [[ -n "$UNSIGNED_BRANCH" ]]; then FIRST_REVISION="$UNSIGNED_BRANCH"
elif [[ "$TARGET_REF" == "$ENV_BRANCH" ]]; then FIRST_REVISION="$ENV_BRANCH"
else FIRST_REVISION="$TARGET"; fi
if [[ "$E2E_PHASE" == base ]]; then
  printf '%s %s\n' "$TARGET" "$BASE" > "$E2E_STATE"
  if [[ -z "$BASE" ]]; then
    SKIP_APP=1 "$ROOT/scripts/bootstrap.sh"
    log "fase base: cluster pronto; sem versão estável anterior, a Application entra na fase deploy"
    exit 0
  fi
fi
# na fase deploy com BASE o cluster e a versão estável já estão de pé
if [[ "$E2E_PHASE" != deploy || -z "$BASE" ]]; then TARGET_REVISION="$FIRST_REVISION" "$ROOT/scripts/bootstrap.sh"; fi

app() { kubectl -n argocd get application web -o json 2>/dev/null || echo '{}'; }
app_field() { app | node -e '
  const a = JSON.parse(require("fs").readFileSync(0)); const s = a.status || {};
  const f = {
    sync: `${(s.sync||{}).status||""}/${(s.sync||{}).revision||""}`,
    synced_rev: ((s.operationState||{}).syncResult||{}).revision || "",
    op_phase: (s.operationState||{}).phase || "",
    health: (s.health||{}).status || "",
    history_rev: ((s.history||[]).slice(-1)[0]||{}).revision || "",
    op: `${(s.operationState||{}).phase||""}: ${(s.operationState||{}).message||""}`,
    errors: [...(s.conditions||[]).map(c => `${c.type}: ${c.message}`), (s.operationState||{}).message||""]
      .filter(m => /sign|gpg|gnupg|verif/i.test(m)).join(" | "),
  };
  console.log(f[process.argv[1]] ?? "");' "$1"; }

wait_synced_healthy() {
  local rev="$1" deadline=$(( $(date +%s) + ${2:-600} )) sig_since="" other_since=""
  log "aguardando Application sincronizada em ${rev:0:12} e Rollout Healthy"
  while (( $(date +%s) < deadline )); do
    local synced phase sigerr hist
    synced="$(app_field sync)"; phase="$(kc get rollout web -o jsonpath='{.status.phase}' 2>/dev/null || true)"
    sigerr="$(app_field errors)"; hist="$(app_field history_rev)"
    echo "  app=$synced health=$(app_field health) rollout=$phase${sigerr:+ ERRO: $sigerr}"
    # verificação GPG recusou a revisão: não adianta esperar (o Argo CD só tenta de novo)
    if [[ -n "$sigerr" ]]; then sig_since="${sig_since:-$(date +%s)}"; (( $(date +%s) - sig_since >= 60 )) && return 1; else sig_since=""; fi
    # o branch andou (promote concorrente) e o Argo CD aplicou OUTRA revisão: falha já, com a causa
    if [[ -n "$hist" && "$hist" != "$rev" && "$synced" == "Synced/$hist" ]]; then
      other_since="${other_since:-$(date +%s)}"
      if (( $(date +%s) - other_since >= 30 )); then
        echo "::error::o Argo CD sincronizou ${hist:0:12}, não ${rev:0:12}: $ENV_BRANCH mudou durante o teste (promote concorrente?). Rode de novo." >&2
        return 1
      fi
    else other_since=""; fi
    if [[ "$synced" == "Synced/$rev" && "$(app_field history_rev)" == "$rev" && "$phase" == "Healthy" ]]; then return 0; fi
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

app_version() { kubectl get --raw "/api/v1/namespaces/$NS/services/web:80/proxy/" 2>/dev/null || echo '{}'; }

# ---------------------------------------------------------------- expect=refused
# Teste NEGATIVO: termina success quando o Argo CD RECUSA a revisão (prova o
# bloqueio) e falha se ela sincronizar. Mesmo critério do cenário unsigned.
if [[ "$EXPECT" == refused ]]; then
  log "expect=refused: o Argo CD precisa recusar ${TARGET:0:12} (sem a assinatura do release) e não aplicar nada"
  SEEN=""; SIGERR=""; BLOCKED_SINCE=""; RESULT=fail
  deadline=$(( $(date +%s) + 300 ))
  while (( $(date +%s) < deadline )); do
    sync="$(app_field sync)"; op="$(app_field op_phase)"; tried="$(app_field synced_rev)"; hist="$(app_field history_rev)"; err="$(app_field errors)"
    rollout="$(kc get rollout web -o name 2>/dev/null || true)"
    echo "  [$(date -u +%H:%M:%S)] sync=$sync operação=$op(${tried:0:12}) último-aplicado=${hist:-<nenhum>} rollout=${rollout:-<nenhum>}${err:+ | ERRO: $err}"
    [[ "$sync" == *"/$TARGET" || -n "$err" ]] && SEEN=1
    [[ -n "$err" ]] && SIGERR="$err"
    if [[ "$hist" == "$TARGET" || ( "$op" == "Succeeded" && "$tried" == "$TARGET" ) ]]; then
      echo "::error::expect=refused, mas o Argo CD SINCRONIZOU ${TARGET:0:12}: a revisão sem a assinatura do release chegou ao cluster"; RESULT=fail; break
    fi
    if [[ -n "$SEEN" && -n "$SIGERR" ]]; then
      BLOCKED_SINCE="${BLOCKED_SINCE:-$(date +%s)}"
      (( $(date +%s) - BLOCKED_SINCE >= 60 )) && { RESULT=refused; break; }
    fi
    sleep 10
  done
  kubectl -n argocd get application web -o yaml | sed -n '/^status:/,$p' > "$REPORT_DIR/refused-application-status.yaml"
  node -e 'const [r,t,ref,e,h]=process.argv.slice(1); console.log(JSON.stringify({test:"expect-refused",result:r,expected:"refused",target:t,target_ref:ref,argo_error:e,last_applied:h||null,checked_at:new Date().toISOString()},null,2))' \
    "$RESULT" "$TARGET" "$TARGET_REF" "$SIGERR" "$(app_field history_rev)" > "$REPORT_DIR/refused.json"
  cat "$REPORT_DIR/refused.json"
  summary "### E2E (smoke, expect=refused): \`$TARGET_REF\` (\`$TARGET\`): **$([[ $RESULT == refused ]] && echo 'RECUSADO pelo Argo CD (bloqueio confirmado)' || echo 'FALHOU: sincronizou ou sem erro de verificação')**" "" \
    "- erro mostrado pelo Argo CD: \`${SIGERR:-<nenhum>}\`" "- último aplicado: \`$(app_field history_rev || true)\`"
  [[ "$RESULT" == refused ]] || { dump; exit 1; }
  log "OK (expect=refused): o Argo CD recusou ${TARGET:0:12} e nada foi aplicado"
  exit 0
fi

# o topo de env/sandbox pode ter andado durante o setup (promote concorrente)
if [[ "$FIRST_REVISION" == "$ENV_BRANCH" ]]; then
  HEAD_NOW="$(fresh_env_head)"
  if [[ "$HEAD_NOW" != "$TARGET" ]]; then
    if release_signed "$HEAD_NOW"; then
      log "AVISO: $ENV_BRANCH andou de ${TARGET:0:12} para ${HEAD_NOW:0:12} durante o setup (promote concorrente); o alvo passa a ser o topo novo, assinado pelo release"
      TARGET="$HEAD_NOW"
      SOURCE_SHA="$(promo "$TARGET" source_commit)"; TARGET_IMAGE="$(promo "$TARGET" image)"
      export GATE_SOURCE_COMMIT="$SOURCE_SHA" GATE_DEPLOY_COMMIT="$TARGET"
    else
      echo "::error::$ENV_BRANCH andou de ${TARGET:0:12} para ${HEAD_NOW:0:12} durante o setup e o topo novo NÃO tem a assinatura do release; abortando em vez de esperar" >&2
      exit 1
    fi
  else
    log "topo de $ENV_BRANCH conferido antes de esperar: ${TARGET:0:12}"
  fi
fi

if [[ "$E2E_PHASE" == deploy && -n "$BASE" ]]; then
  log "fase deploy: ${BASE:0:12} já ficou Healthy na fase base"
elif ! wait_synced_healthy "$( [[ -n "$BASE" ]] && echo "$BASE" || echo "$TARGET")" 900; then
  dump
  SIGERR="$(app_field errors)"
  if [[ -n "$SIGERR" ]]; then
    echo "::error title=Argo CD recusou ${TARGET:0:12}::$SIGERR"
    summary "### E2E ($SCENARIO): Argo CD RECUSOU \`$TARGET\`" "" "Erro de verificação: \`$SIGERR\`"
  fi
  exit 1
fi
log "versão servida: $(app_version)"
if [[ "$E2E_PHASE" == base ]]; then
  log "fase base: ${BASE:0:12} Healthy; a imagem nova ainda não foi aplicada"
  exit 0
fi

# ---------------------------------------------------------------- unsigned
if [[ "$SCENARIO" == "unsigned" ]]; then
  H="$TARGET"
  LIMITS_BEFORE="$(kc get rollout web -o jsonpath='{.spec.template.spec.containers[0].resources.limits}')"
  STABLE_BEFORE="$(kc get rollout web -o jsonpath='{.status.stableRS}')"
  WT="$(mktemp -d)"
  git worktree add --quiet --detach "$WT" "$H"
  # o manifest reprovado do QA: Rollout sem resources.limits
  sed -i.bak '/^ *limits:$/,+2d' "$WT/deploy/rollout.yaml"; rm -f "$WT/deploy/rollout.yaml.bak"
  ! grep -q 'limits:' "$WT/deploy/rollout.yaml" || { echo "falhei ao remover limits" >&2; exit 1; }
  "${G[@]}" -C "$WT" -c commit.gpgsign=false commit --quiet -am "teste e2e: push direto SEM assinatura em $UNSIGNED_BRANCH (Rollout sem limits; run ${GITHUB_RUN_ID:-local})"
  U="$(git -C "$WT" rev-parse HEAD)"
  git worktree remove --force "$WT"; WT=""
  release_signed "$U" && { echo "o commit de teste saiu assinado?" >&2; exit 1; }
  log "push direto (fast-forward) do commit NÃO assinado ${U:0:12} em $UNSIGNED_BRANCH (topo assinado era ${H:0:12})"
  git push --quiet origin "$U:refs/heads/$UNSIGNED_BRANCH"
  PUSHED_AT="$(now)"
  kubectl -n argocd annotate application web argocd.argoproj.io/refresh=hard --overwrite >/dev/null

  SEEN=""; SIGERR=""; BLOCKED_SINCE=""; RESULT=fail
  deadline=$(( $(date +%s) + 300 ))
  while (( $(date +%s) < deadline )); do
    # history só recebe syncs que deram certo; operationState mostra a TENTATIVA
    sync="$(app_field sync)"; op="$(app_field op_phase)"; tried="$(app_field synced_rev)"; hist="$(app_field history_rev)"
    err="$(app_field errors)"; limits="$(kc get rollout web -o jsonpath='{.spec.template.spec.containers[0].resources.limits}')"
    echo "  [$(date -u +%H:%M:%S)] sync=$sync operação=$op(${tried:0:12}) último-aplicado=${hist:0:12} limits=${limits:-<nenhum>}${err:+ | ERRO: $err}"
    [[ "$sync" == *"/$U" ]] && SEEN=1
    [[ -n "$err" ]] && SIGERR="$err"
    if [[ -z "$limits" || "$hist" == "$U" || ( "$op" == "Succeeded" && "$tried" == "$U" ) ]]; then RESULT=fail; echo "::error::o commit não assinado chegou ao cluster"; break; fi
    if [[ -n "$SEEN" && -n "$SIGERR" ]]; then
      BLOCKED_SINCE="${BLOCKED_SINCE:-$(date +%s)}"
      # segura 60 s depois de o Argo CD ver o commit (vários ciclos de reconciliação de 30 s)
      if (( $(date +%s) - BLOCKED_SINCE >= 60 )); then RESULT=blocked; break; fi
    fi
    sleep 10
  done
  STABLE_AFTER="$(kc get rollout web -o jsonpath='{.status.stableRS}')"
  [[ "$RESULT" == blocked && "$STABLE_AFTER" != "$STABLE_BEFORE" ]] && RESULT=fail
  kubectl -n argocd get application web -o yaml | sed -n '/^status:/,$p' > "$REPORT_DIR/unsigned-application-status.yaml"
  node -e 'const [r,u,h,e,s,b,l,p,v,br]=process.argv.slice(1); console.log(JSON.stringify({test:"unsigned-commit-env-branch",result:r,branch:br,unsigned_commit:u,signed_head:h,argo_error:e,stable_rs:s,limits_before:JSON.parse(b||"null"),live_limits:JSON.parse(l||"null"),pushed_at:p,checked_at:new Date().toISOString(),served:JSON.parse(v||"{}")},null,2))' \
    "$RESULT" "$U" "$H" "$SIGERR" "$STABLE_AFTER" "$LIMITS_BEFORE" "$(kc get rollout web -o jsonpath='{.spec.template.spec.containers[0].resources.limits}')" "$PUSHED_AT" "$(app_version)" "$UNSIGNED_BRANCH" > "$REPORT_DIR/unsigned.json"
  cat "$REPORT_DIR/unsigned.json"
  summary "### E2E (unsigned): commit sem assinatura em \`$UNSIGNED_BRANCH\` (nascido do topo de \`$ENV_BRANCH\`): **$([[ $RESULT == blocked ]] && echo 'NÃO sincronizou (bloqueado)' || echo 'FALHOU: chegou ao cluster ou sem erro de verificação')**" "" \
    "- commit não assinado: \`$U\` (Rollout sem limits, push direto)" "- topo assinado pelo release: \`$H\` (continua aplicado; ReplicaSet estável \`$STABLE_AFTER\`)" \
    "- erro mostrado pelo Argo CD: \`${SIGERR:-<nenhum>}\`" "- limits no cluster: \`$(kc get rollout web -o jsonpath='{.spec.template.spec.containers[0].resources.limits}')\`"
  [[ "$RESULT" == blocked ]] || { dump; exit 1; }
  log "OK: o Argo CD recusou o commit não assinado e o cluster continua na promoção assinada"
  exit 0
fi

if [[ -z "$BASE" ]]; then
  if [[ "$RECORD" == "1" && "$SCENARIO" == "canary" ]]; then
    # primeiro deploy (sem versão anterior): registra direto como success
    DEP_ID="$(node scripts/record-deployment.js start --sha "$SOURCE_SHA" --image "$TARGET_IMAGE" --deploy-commit "$TARGET" --description "primeiro deploy ${SOURCE_SHA:0:7}")"
    node scripts/record-deployment.js finish --id "$DEP_ID" --state success --description "primeiro deploy: Healthy (sem canary)"
    DEPLOY_ID="$(node scripts/emit-event.js deploy-id --run-id "${GITHUB_RUN_ID:-local}" --deploy-commit "$TARGET")"
    emit deploy-started --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --deploy-commit "$TARGET" --image "$TARGET_IMAGE" --scenario first
    emit deploy-finished --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --result success --lead-time auto --github-deployment-id "$DEP_ID"
    node scripts/learning-append.js deploy --status success --commit "$SOURCE_SHA" --source-commit "$SOURCE_SHA" --deploy-commit "$TARGET" \
      --deployment-id "$DEP_ID" --image "$TARGET_IMAGE" --out "$REPORT_DIR/deploy.json" || echo "aviso: learning-data indisponível"
  fi
  summary "### E2E ($SCENARIO): \`$TARGET\` Synced + Healthy" "" "- código: \`${SOURCE_SHA:-?}\`, imagem \`${TARGET_IMAGE:-?}\`"
  log "smoke OK"
  exit 0
fi

STABLE_HASH="$(kc get rollout web -o jsonpath='{.status.stableRS}')"
STARTED_AT="$(now)"
DEP_ID=""
# deployid = run + commit de promoção: o MESMO que o job promote calculou no release
DEPLOY_ID="$(node scripts/emit-event.js deploy-id --run-id "${GITHUB_RUN_ID:-local}" --deploy-commit "$TARGET")"
[[ -n "${GITHUB_OUTPUT:-}" ]] && echo "deploy_id=$DEPLOY_ID" >> "$GITHUB_OUTPUT"
if [[ "$RECORD" == "1" ]]; then
  # chamado pelo release, o deploy.started já foi gravado pelo job promote (mesmo id, outro corpo:
  # gravar de novo daria 409, a base é append-only); incident/dispatch manual grava aqui
  if [[ "${EVENTS_WORKFLOW:-}" != "release.yml" ]]; then
    emit deploy-started --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --deploy-commit "$TARGET" --image "$TARGET_IMAGE" --scenario "$SCENARIO"
  fi
  if [[ -n "${EVENTS_URL:-}" ]] && kubectl -n argo-rollouts get configmap argo-rollouts-notification-configmap >/dev/null 2>&1; then
    # o Argo Rollouts notifications passa a mandar este deployid com o MESMO repo/workflow/run do runner:
    # deploy.canary.step e deploy.rollback das duas fontes saem com o mesmo id e o mesmo corpo
    CTX="$(node scripts/emit-event.js argo-context --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --deploy-commit "$TARGET" --stable-commit "$BASE")"
    kubectl -n argo-rollouts patch configmap argo-rollouts-notification-configmap --type merge \
      -p "$(node -e 'console.log(JSON.stringify({data:{context:process.argv[1]}}))' "$CTX")" >/dev/null || true
  fi
fi
if [[ "$RECORD" == "1" ]]; then
  DEP_ID="$(node scripts/record-deployment.js start --sha "$SOURCE_SHA" --image "$TARGET_IMAGE" --deploy-commit "$TARGET" --description "$SCENARIO ${TARGET:0:7}")"
  log "GitHub Deployment $DEP_ID criado (in_progress)"
fi

# ---------------------------------------------------------------- identidade do build (correção 9)
# O esperado vem do CI: EXPECT_COMMIT (github.sha do release que chamou) ou, sem ele
# (dispatch manual), o source_commit do promotion.json ASSINADO do alvo. Nunca da imagem.
CHECK_IDENTITY=0; IDENTITY=pending; IDENTITY_MSG=""
if [[ "$SCENARIO" == "canary" ]]; then
  CHECK_IDENTITY=1
  IDENTITY_COMMIT="${EXPECT_COMMIT:-$SOURCE_SHA}"
  if [[ -n "$EXPECT_COMMIT" && "$EXPECT_COMMIT" != "$SOURCE_SHA" ]]; then
    echo "::error::identidade: o alvo ${TARGET:0:12} promove ${SOURCE_SHA:-?}, não o commit deste release ($EXPECT_COMMIT)" >&2
    exit 1
  fi
  ID_EXP="$(node scripts/identity.js expected --commit "$IDENTITY_COMMIT")" || { echo "::error::identidade: commit esperado $IDENTITY_COMMIT fora do histórico" >&2; exit 1; }
  IDENTITY_COMMIT="$(node -e 'console.log(JSON.parse(process.argv[1]).commit)' "$ID_EXP")"
  IDENTITY_VERSION="$(node -e 'console.log(JSON.parse(process.argv[1]).version)' "$ID_EXP")"
  FULL_STEP="$(kc get rollout web -o json | node -e 'const r=JSON.parse(require("fs").readFileSync(0));const s=(((r.spec||{}).strategy||{}).canary||{}).steps||[];const i=s.findIndex(x=>x.setWeight===100);console.log(i<0?s.length:i)')"
  log "identidade: o canary precisa responder commit=$IDENTITY_COMMIT version=$IDENTITY_VERSION ($([[ -n $EXPECT_COMMIT ]] && echo 'github.sha do release' || echo 'source_commit do promotion.json assinado')) antes do passo $FULL_STEP (setWeight 100)"
fi
abort_rollout() { # o mesmo que kubectl argo rollouts abort: status.abort = true (rollback para a estável)
  log "ABORT do Rollout: $1"
  kc patch rollout web --subresource=status --type=merge -p '{"status":{"abort":true}}' >/dev/null
}
identity_canary() { # identity_canary <hash do canary>: confere um pod PRONTO do canary pelo proxy do API server
  local pod body rc=0
  pod="$(kc get pods -l "app=web,rollouts-pod-template-hash=$1" -o jsonpath='{range .items[?(@.status.containerStatuses[0].ready==true)]}{.metadata.name}{"\n"}{end}' 2>/dev/null | head -1)"
  [[ -n "$pod" ]] || return 0
  body="$(mktemp)"   # fora de gates-report/: o corpo pode ter campo extra (segredo) e não vai para artefato
  kubectl get --raw "/api/v1/namespaces/$NS/pods/$pod:8080/proxy/" > "$body" 2>/dev/null || : > "$body"
  node scripts/identity.js check --body-file "$body" --error "pod $pod sem resposta pelo proxy" --expect-commit "$IDENTITY_COMMIT" \
    --expect-version "$IDENTITY_VERSION" --name "canary $pod" --expect pass --out "$REPORT_DIR/identity.json" || rc=$?
  rm -f "$body"
  case "$rc" in
    0) IDENTITY=ok; log "identidade confirmada no canary ($pod): commit $IDENTITY_COMMIT" ;;
    1) IDENTITY=fail; IDENTITY_MSG="$(node -e 'console.log(require(process.argv[1]).result.errors.join("; "))' "$REPORT_DIR/identity.json")"
       abort_rollout "identidade do build: $IDENTITY_MSG" ;;
    *) IDENTITY_MSG="$(node -e 'console.log(require(process.argv[1]).result.errors.join("; "))' "$REPORT_DIR/identity.json" 2>/dev/null || true)" ;;  # inconclusivo: tenta de novo no próximo ciclo
  esac
}

# topo conferido AGORA: se um promote andou o branch, o canary fica preso ao SHA do alvo
if [[ "$SCENARIO" == "canary" && "$(fresh_env_head)" == "$TARGET" ]]; then ARGO_REVISION="$ENV_BRANCH"; else ARGO_REVISION="$TARGET"; fi
log "Argo CD passa a acompanhar $ARGO_REVISION (= ${TARGET:0:12}; simula o auto-sync do push do promote)"
kubectl -n argocd patch application web --type merge -p "{\"spec\":{\"source\":{\"targetRevision\":\"$ARGO_REVISION\"}}}"

OUTCOME=""
EMITTED_RUNS=0
deadline=$(( $(date +%s) + 900 ))
while (( $(date +%s) < deadline )); do
  cur="$(kc get rollout web -o jsonpath='{.status.currentPodHash}')"
  stable="$(kc get rollout web -o jsonpath='{.status.stableRS}')"
  phase="$(kc get rollout web -o jsonpath='{.status.phase}')"
  abort="$(kc get rollout web -o jsonpath='{.status.abort}')"
  step="$(kc get rollout web -o jsonpath='{.status.currentStepIndex}')"
  ready_canary="$(kc get rs -l "rollouts-pod-template-hash=$cur" -o jsonpath='{.items[0].status.readyReplicas}' 2>/dev/null || true)"
  sigerr="$(app_field errors)"
  echo "  [$(date -u +%H:%M:%S)] phase=$phase passo=$step pods-canary-prontos=${ready_canary:-0}/5 estável=$stable canary=$cur abort=${abort:-false}${sigerr:+ ERRO Argo: $sigerr}$([[ $CHECK_IDENTITY == 1 ]] && echo " identidade=$IDENTITY")"
  # cada análise concluída vira um deploy.canary.step (com a taxa de erro medida), enquanto roda
  done_runs="$(kc get analysisrun -o jsonpath='{range .items[*]}{.status.phase}{"\n"}{end}' 2>/dev/null | grep -cE '^(Successful|Failed|Error|Inconclusive)$' || true)"
  if [[ "$RECORD" == "1" && "${done_runs:-0}" -gt "$EMITTED_RUNS" ]]; then
    kc get analysisrun -o json > "$REPORT_DIR/analysisruns-live.json" 2>/dev/null \
      && emit canary --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --runs "$REPORT_DIR/analysisruns-live.json" --since "$STARTED_AT" &
    EMITTED_RUNS="$done_runs"
  fi
  if [[ "$abort" == "true" ]]; then OUTCOME=failure; break; fi
  # correção 9: identidade do canary ANTES do passo de 100%; não confirmada até lá = abort
  if [[ "$CHECK_IDENTITY" == "1" && "$IDENTITY" == "pending" && -n "$cur" && "$cur" != "$STABLE_HASH" && "${ready_canary:-0}" -ge 1 ]]; then identity_canary "$cur"; fi
  # só vale para a revisão NOVA: logo depois da troca do targetRevision o status ainda é o da base
  # (passo final, canary = estável; release 50704221804 abortou por isso antes de o canary existir)
  if [[ "$CHECK_IDENTITY" == "1" && "$IDENTITY" == "pending" && -n "$cur" && "$cur" != "$STABLE_HASH" && "${step:-0}" -ge "$FULL_STEP" ]]; then
    IDENTITY=fail; IDENTITY_MSG="identidade não confirmada antes do passo setWeight 100 (${IDENTITY_MSG:-pod do canary sem resposta})"
    abort_rollout "$IDENTITY_MSG"
  fi
  if [[ "$IDENTITY" == "fail" ]]; then
    # o abort precisa ficar no status da revisão nova; se ainda não está, aplica de novo (idempotente)
    [[ "$abort" != "true" && -n "$cur" && "$cur" != "$STABLE_HASH" ]] && { abort_rollout "$IDENTITY_MSG" || true; }
    sleep 2; continue   # nunca conta como sucesso
  fi
  if [[ "$cur" != "$STABLE_HASH" && "$stable" == "$cur" && "$phase" == "Healthy" ]]; then OUTCOME=success; break; fi
  sleep 5
done
[[ -z "$OUTCOME" ]] && { dump; OUTCOME=failure; echo "timeout aguardando o canary" >&2; }
# correção 9: canary que nunca fica pronto (ex.: o app não sobe com GIT_SHA "unknown") e identidade não confirmada: aborta
if [[ "$CHECK_IDENTITY" == "1" && "$IDENTITY" == "pending" && "$OUTCOME" == "failure" ]]; then
  IDENTITY=fail; IDENTITY_MSG="identidade não confirmada até o timeout (${IDENTITY_MSG:-nenhum pod do canary pronto})"
  abort_rollout "$IDENTITY_MSG" || true
fi

ABORTED_AT=""; RESTORED_AT=""
if [[ "$OUTCOME" == "failure" ]]; then
  log "canary abortado: verificando rollback automático para $STABLE_HASH"
  # estado lido do que o Argo Rollouts grava (status do Rollout + ReplicaSets), a cada 2 s
  for _ in $(seq 1 90); do
    read -r restored ab ready others < <(kc get rollout,rs -l app=web -o json | node scripts/rollback-times.js --stable "$STABLE_HASH")
    [[ "$ab" != "-" ]] && ABORTED_AT="$ab"
    echo "  [$(date -u +%H:%M:%S)] abortado em=${ABORTED_AT:-?} estável prontas=$ready réplicas fora da estável=$others"
    if [[ "$restored" == "1" ]]; then RESTORED_AT="$(now)"; ROLLED_BACK=1; break; fi
    sleep 2
  done
  if [[ "${ROLLED_BACK:-0}" == "1" ]]; then
    log "rollback concluído: 100% na versão estável (abort $ABORTED_AT pelo Argo Rollouts, restaurado $RESTORED_AT)"
  else
    dump; echo "rollback NÃO confirmado" >&2
  fi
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
  # horários primeiro: a descrição do status é cortada em 140 caracteres
  DESC="rollback G9 aborted_at=${ABORTED_AT:-?} restored_at=${RESTORED_AT:-?} (erro máx. ${G9_VALUE:-?})"
  LEARN=rollback
  if [[ "$IDENTITY" == "fail" ]]; then
    DESC="rollback identidade aborted_at=${ABORTED_AT:-?} restored_at=${RESTORED_AT:-?} (imagem ≠ release)"
    G9_ERRORS="identidade do build: $IDENTITY_MSG"
  fi
fi

if [[ "$RECORD" == "1" ]]; then
  node scripts/record-deployment.js finish --id "$DEP_ID" --state "$OUTCOME" --description "$DESC"
  wait || true # envios de etapas do canary ainda em andamento
  # G9 (gates-report/G9.json) + etapas finais do canary + rollback + fim do deploy, todos com o mesmo deployid
  mkdir -p "$REPORT_DIR/g9-only" && cp "$REPORT_DIR/G9.json" "$REPORT_DIR/g9-only/"
  emit gates --dir "$REPORT_DIR/g9-only" --source-commit "$SOURCE_SHA" --deploy-commit "$TARGET"
  emit canary --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --runs "$REPORT_DIR/analysisruns.json" --since "$STARTED_AT"
  if [[ "$LEARN" == "rollback" ]]; then
    # mesmo fato que o Argo Rollouts notifications manda (on-rollout-aborted); taxa e restored_at vão no deploy.finished
    emit rollback --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --threshold 0.05 \
      --from "${TARGET:0:12}" --to "${BASE:0:12}" --aborted-at "$ABORTED_AT"
    ROLLBACK_FLAG="--rollback"
  fi
  RESULT="$([[ "$OUTCOME" == success ]] && echo success || { [[ "${ROLLED_BACK:-0}" == 1 ]] && echo aborted || echo failure; })"
  emit deploy-finished --deploy-id "$DEPLOY_ID" --source-commit "$SOURCE_SHA" --result "$RESULT" --lead-time auto \
    --started-at "$STARTED_AT" --restored-at "$RESTORED_AT" --github-deployment-id "$DEP_ID" --error-rate "${G9_VALUE}" ${ROLLBACK_FLAG:-}
  node scripts/learning-append.js gates --dir "$REPORT_DIR" --source-commit "$SOURCE_SHA" --deploy-commit "$TARGET" || echo "aviso: learning-data indisponível"
  node scripts/learning-append.js deploy --status "$LEARN" --commit "$SOURCE_SHA" --source-commit "$SOURCE_SHA" --deploy-commit "$TARGET" --value "${G9_VALUE}" \
    --message "$([[ $LEARN == success ]] || { [[ $IDENTITY == fail ]] && echo "rollback $G9_ERRORS" || echo "rollback G9: $G9_ERRORS"; })" --deployment-id "$DEP_ID" --image "$TARGET_IMAGE" \
    --started-at "$STARTED_AT" --aborted-at "$ABORTED_AT" --restored-at "$RESTORED_AT" \
    --out "$REPORT_DIR/deploy.json" \
    || echo "aviso: learning-data indisponível"
fi

summary "### E2E ($SCENARIO): desfecho \`$OUTCOME\` (esperado \`$EXPECT\`)" "" \
  "- alvo (commit de ambiente): \`$TARGET\`; código \`${SOURCE_SHA:-?}\`; imagem \`${TARGET_IMAGE:-?}\`" \
  "- base estável: \`${BASE}\` (ReplicaSet \`$STABLE_HASH\`)" \
  "- G9: $DESC" \
  "$([[ $CHECK_IDENTITY == 1 ]] && echo "- identidade do build (correção 9): \`$IDENTITY\` (esperado commit \`$IDENTITY_COMMIT\`, version \`$IDENTITY_VERSION\`)${IDENTITY_MSG:+: $IDENTITY_MSG}")" \
  "$([[ -n "$DEP_ID" ]] && echo "- GitHub Deployment: $DEP_ID ($OUTCOME)")"

log "desfecho=$OUTCOME esperado=$EXPECT$([[ $CHECK_IDENTITY == 1 ]] && echo " identidade=$IDENTITY")"
# canary aprovado pela análise sem a identidade confirmada (não deveria acontecer: o abort vem antes do 100%)
if [[ "$CHECK_IDENTITY" == "1" && "$OUTCOME" == "success" && "$IDENTITY" != "ok" ]]; then
  echo "::error::identidade do build não confirmada: $IDENTITY_MSG" >&2; exit 1
fi
if [[ "$OUTCOME" == "failure" && "${ROLLED_BACK:-0}" != "1" ]]; then
  echo "falha sem rollback confirmado" >&2
  exit 1
fi
[[ "$OUTCOME" == "$EXPECT" ]]
