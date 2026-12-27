#!/usr/bin/env bash
# Promoção para o ambiente sandbox: o ÚNICO escritor do branch env/sandbox,
# que é o que o Argo CD sincroniza (argocd/application.yaml). Chamado pelo
# job promote do release.yml; também roda local para testes (ENV_BRANCH de teste).
#
# Antes de assinar, confere (qualquer falha = nada é escrito):
#   1. no Actions, o run é da main (GITHUB_REF == refs/heads/main);
#   2. SOURCE_SHA é ancestral de origin/main (git merge-base --is-ancestor);
#   3. os relatórios G1-G8 em REPORT_DIRS são deste SHA, deste run, e passaram;
#   4. SOURCE_SHA não é mais antigo que o código já promovido (sem downgrade por re-run);
#   5. a chave de assinatura é a mesma cuja pública está em RELEASE_PUBKEY_FILE.
# Depois: renderiza o PACOTE de SOURCE_SHA (scripts/render.js: só os 4 manifestos
# da lista branca, da árvore do git; nunca mais git archive de deploy/ inteiro),
# confere que o checksum é o MESMO que o G7 validou e o G10 testou neste run,
# fixa a imagem no DIGEST publicado, grava promotion.json e cria um commit
# ASSINADO (GPG) em cima do env/sandbox atual.
#
# Variáveis: SOURCE_SHA (padrão GITHUB_SHA), DIGEST (sha256:...), RUN_ID,
#   RUN_URL, REPORT_DIRS ("dir1 dir2"), SIGNING_KEY (chave privada ASCII,
#   vinda do secret RELEASE_GPG_PRIVATE_KEY; nunca gravada no repo),
#   ENV_BRANCH (env/sandbox), MAIN_REF (origin/main), REMOTE (origin),
#   RELEASE_PUBKEY_FILE (argocd/release-signing-key.asc), PUSH=0 não publica.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SOURCE_SHA="${SOURCE_SHA:-${GITHUB_SHA:-}}"
DIGEST="${DIGEST:?DIGEST obrigatório (sha256:...)}"
RUN_ID="${RUN_ID:-${GITHUB_RUN_ID:-}}"
RUN_URL="${RUN_URL:-}"
REPORT_DIRS="${REPORT_DIRS:?REPORT_DIRS obrigatório}"
ENV_BRANCH="${ENV_BRANCH:-env/sandbox}"
REMOTE="${REMOTE:-origin}"
MAIN_REF="${MAIN_REF:-$REMOTE/main}"
RELEASE_PUBKEY_FILE="${RELEASE_PUBKEY_FILE:-$ROOT/argocd/release-signing-key.asc}"
PUSH="${PUSH:-1}"
BOT_NAME="esteira-release"
BOT_EMAIL="esteira-bot@users.noreply.github.com"

# OpenPGP explícito: a config global da máquina pode usar gpg.format=ssh.
G=(git -c gpg.format=openpgp -c gpg.program=gpg)
log() { printf '==> %s\n' "$*"; }
die() { echo "::error title=promote::$*" >&2; exit 1; }
out() { [[ -n "${GITHUB_OUTPUT:-}" ]] && echo "$1=$2" >> "$GITHUB_OUTPUT"; echo "$1=$2"; }

[[ -n "$SOURCE_SHA" ]] || die "SOURCE_SHA ausente"
if [[ -n "${GITHUB_ACTIONS:-}" && "${GITHUB_REF:-}" != "refs/heads/main" ]]; then
  die "promote só roda a partir da main (ref atual: ${GITHUB_REF:-?})"
fi

git fetch --quiet "$REMOTE" "+refs/heads/main:refs/remotes/$REMOTE/main"
git fetch --quiet "$REMOTE" "+refs/heads/$ENV_BRANCH:refs/remotes/$REMOTE/$ENV_BRANCH" 2>/dev/null || true
SOURCE_SHA="$(git rev-parse "$SOURCE_SHA^{commit}")"

log "1/5 $SOURCE_SHA está na main?"
git merge-base --is-ancestor "$SOURCE_SHA" "$MAIN_REF" || die "$SOURCE_SHA não é ancestral de $MAIN_REF"

log "2/5 gates G1-G8 deste SHA passaram neste run ($RUN_ID)?"
dir_args=(); for d in $REPORT_DIRS; do dir_args+=(--dir "$d"); done
node scripts/promote.js verify --sha "$SOURCE_SHA" --run-id "$RUN_ID" "${dir_args[@]}" || die "gates não aprovados para $SOURCE_SHA neste run"

log "2b/5 o pacote de ${SOURCE_SHA:0:12} é o mesmo que o G7 validou (e o G10 testou)?"
RENDER_DIR="$(mktemp -d)"
node scripts/render.js --commit "$SOURCE_SHA" --out "$RENDER_DIR" --strict || die "render do pacote de $SOURCE_SHA falhou (árvore fora da lista branca?)"
first_dir="${REPORT_DIRS%% *}"
node scripts/promote.js package --sha "$SOURCE_SHA" --rendered "$RENDER_DIR/package.json" --require "$first_dir" "${dir_args[@]}" || die "pacote diferente do validado no G7/G10 deste run"
PACKAGE_SHA="$(node -e 'console.log(require(process.argv[1]).sha256)' "$RENDER_DIR/package.json")"
echo "promote pacote: $PACKAGE_SHA"

log "3/5 chave de assinatura confere com $RELEASE_PUBKEY_FILE?"
export GNUPGHOME; GNUPGHOME="$(mktemp -d)"; chmod 700 "$GNUPGHOME"
trap 'gpgconf --kill gpg-agent >/dev/null 2>&1 || true; rm -rf "$GNUPGHOME" "${WORK:-}" "${RENDER_DIR:-}"' EXIT
if [[ -n "${SIGNING_KEY:-}" ]]; then
  printf '%s\n' "$SIGNING_KEY" | gpg --batch --quiet --import 2>/dev/null
fi
KEY_FPR="$(gpg --batch --with-colons --list-secret-keys 2>/dev/null | awk -F: '/^fpr/ {print $10; exit}')"
[[ -n "$KEY_FPR" ]] || die "chave de assinatura ausente (secret RELEASE_GPG_PRIVATE_KEY)"
PUB_FPR="$(gpg --batch --with-colons --show-keys "$RELEASE_PUBKEY_FILE" | awk -F: '/^fpr/ {print $10; exit}')"
[[ "$KEY_FPR" == "$PUB_FPR" ]] || die "a chave do secret ($KEY_FPR) não é a chave pública versionada ($PUB_FPR)"

last_signed() { # promoção mais recente (assinada pela chave do release) alcançável do topo
  # Correção 12: com o ruleset ninguém limpa env/sandbox com force push, então o topo pode
  # ter QUALQUER coisa sem assinatura por cima. --topo-order mostra todo commit antes dos
  # seus pais: um merge com a promoção antiga no primeiro pai, ou mais de 50 commits sem
  # assinatura, não escondem a mais recente (e a checagem de downgrade abaixo depende dela).
  local c
  for c in $(git rev-list --topo-order "$1" 2>/dev/null); do
    if "${G[@]}" verify-commit "$c" >/dev/null 2>&1; then echo "$c"; return 0; fi
  done
}

WORK="$(mktemp -d)"
for attempt in 1 2 3; do
  PREV="$(git rev-parse --verify --quiet "refs/remotes/$REMOTE/$ENV_BRANCH" || true)"
  BASE=""; [[ -n "$PREV" ]] && BASE="$(last_signed "$PREV" || true)"

  log "4/5 sem downgrade? (env atual: ${PREV:-<branch novo>}, última promoção assinada: ${BASE:-<nenhuma>})"
  if [[ -n "$BASE" ]]; then
    PREV_SOURCE="$(git show "$BASE:promotion.json" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).source_commit||"")}catch{console.log("")}})')"
    if [[ -n "$PREV_SOURCE" && "$PREV_SOURCE" != "$SOURCE_SHA" ]] && git merge-base --is-ancestor "$SOURCE_SHA" "$PREV_SOURCE" 2>/dev/null; then
      die "$SOURCE_SHA é mais antigo que o código já promovido ($PREV_SOURCE); para voltar versão faça revert na main"
    fi
  fi

  log "5/5 montando a árvore: pacote $PACKAGE_SHA de ${SOURCE_SHA:0:12} + digest $DIGEST"
  rm -rf "$WORK/tree"; mkdir -p "$WORK/tree"
  cp -R "$RENDER_DIR/deploy" "$WORK/tree/deploy"
  node scripts/promote.js pin --dir "$WORK/tree/deploy" --digest "$DIGEST"
  node scripts/promote.js record --sha "$SOURCE_SHA" --digest "$DIGEST" --run-id "$RUN_ID" --run-url "$RUN_URL" \
    --previous "${BASE:-}" --package-sha "$PACKAGE_SHA" "${dir_args[@]}" > "$WORK/tree/promotion.json"
  cat > "$WORK/tree/README.md" <<README
# env/sandbox

Branch de ambiente: é o que o Argo CD sincroniza (AppProject \`sandbox\`, só aceita
commits assinados pela chave do release). Escrito SOMENTE pelo job promote do
workflow release (scripts/promote.sh). Não edite: um commit sem a assinatura do
release não sincroniza. Origem de cada versão: promotion.json.
README
  export GIT_INDEX_FILE="$WORK/index"
  rm -f "$GIT_INDEX_FILE"
  git --work-tree="$WORK/tree" add -A .
  TREE="$(git write-tree)"
  unset GIT_INDEX_FILE

  if [[ -n "$BASE" && "$PREV" == "$BASE" && "$(git rev-parse "$TREE:deploy")" == "$(git rev-parse "$PREV:deploy" 2>/dev/null)" ]]; then
    log "deploy/ idêntico ao já promovido: nada a promover"
    out deploy_sha "$PREV"; out base_sha "$(git rev-parse "$PREV^" 2>/dev/null || echo "")"; out changed false
    exit 0
  fi

  MSG="promote: ${SOURCE_SHA:0:7} -> sandbox (G1-G8 aprovados, run ${RUN_ID:-local})

source_commit: $SOURCE_SHA
image: $(node -e 'console.log(require(process.argv[1]).image)' "$WORK/tree/promotion.json")
run: ${RUN_URL:-local}"
  parent=(); [[ -n "$PREV" ]] && parent=(-p "$PREV")
  NEW="$(GIT_AUTHOR_NAME="$BOT_NAME" GIT_AUTHOR_EMAIL="$BOT_EMAIL" GIT_COMMITTER_NAME="$BOT_NAME" GIT_COMMITTER_EMAIL="$BOT_EMAIL" \
    "${G[@]}" commit-tree "-S$KEY_FPR" ${parent[@]+"${parent[@]}"} -m "$MSG" "$TREE")"
  "${G[@]}" verify-commit "$NEW" 2>&1 | sed 's/^/    /' || die "assinatura do commit $NEW não confere"

  if [[ "$PUSH" != "1" ]]; then
    log "PUSH=0: commit $NEW criado e não publicado"; out deploy_sha "$NEW"; out base_sha "${BASE:-}"; out changed true; exit 0
  fi
  if git push --quiet "$REMOTE" "$NEW:refs/heads/$ENV_BRANCH"; then
    log "promovido: $ENV_BRANCH = $NEW (assinado por $KEY_FPR)"
    if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
      printf '### Promovido: `%s` → `%s`\n\n- commit de ambiente (assinado, chave `%s`): `%s`\n- base (promoção assinada anterior): `%s`\n- imagem: `%s`\n' \
        "${SOURCE_SHA:0:7}" "$ENV_BRANCH" "$KEY_FPR" "$NEW" "${BASE:-<nenhuma>}" "$(git show "$NEW:promotion.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).image))')" >> "$GITHUB_STEP_SUMMARY"
    fi
    out deploy_sha "$NEW"; out base_sha "${BASE:-}"; out changed true
    exit 0
  fi
  log "push recusado (tentativa $attempt): $ENV_BRANCH mudou; refazendo sobre o topo novo"
  git fetch --quiet "$REMOTE" "+refs/heads/$ENV_BRANCH:refs/remotes/$REMOTE/$ENV_BRANCH" || true
  sleep $((attempt * 3))
done
die "não consegui publicar em $ENV_BRANCH"
