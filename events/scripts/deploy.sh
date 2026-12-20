#!/usr/bin/env bash
# Publica a base de eventos sem passo manual (usado por .github/workflows/events-deploy.yml).
#
# Entrada (env, todos obrigatórios; no Actions vêm dos secrets do repo):
#   CLOUDFLARE_API_TOKEN   token Custom só com Workers Scripts: Edit e D1: Edit
#   CLOUDFLARE_ACCOUNT_ID  conta da Cloudflare
#   EVENTS_TOKEN           Bearer de ingestão (o mesmo que os workflows usam para enviar eventos)
#   DASHBOARD_PASSWORD     senha do dashboard (AUTH_MODE = "password")
#
# Passos, todos idempotentes:
#   1. confere os 4 secrets, o subdomínio workers.dev da conta (GET /workers/subdomain) e
#      se events/config/events-url.txt é exatamente https://<name>.<subdomínio>.workers.dev;
#   2. acha o D1 "esteira-events" por nome (wrangler d1 list --json) e cria se faltar;
#      grava o id no wrangler.toml da cópia de trabalho (não é commitado);
#   3. aplica as migrações no D1 remoto;
#   4. grava EVENTS_TOKEN e DASHBOARD_PASSWORD no Worker (wrangler secret put, valor por stdin);
#   5. wrangler deploy.
#
# Os valores dos secrets nunca vão para argv nem para o log: sem set -x, entrada por
# stdin (printf é builtin), token da API para o curl por stdin (-K -), e ::add-mask::
# no Actions. Opções de teste: WRANGLER (comando do wrangler), CF_API_BASE, D1_NAME,
# EVENTS_URL_FILE (arquivo da URL; ver scripts/events-url.sh).
set -euo pipefail
set +x

D1_NAME="${D1_NAME:-esteira-events}"
CF_API_BASE="${CF_API_BASE:-https://api.cloudflare.com/client/v4}"
EVENTS_URL_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/events-url.sh"
read -r -a WRANGLER_CMD <<< "${WRANGLER:-npx --no-install wrangler}"

log() { printf 'deploy: %s\n' "$*"; }
fail() {
  if [[ -n "${GITHUB_ACTIONS:-}" ]]; then printf '::error title=events-deploy::%s\n' "$1"; fi
  printf 'deploy: ERRO: %s\n' "$1" >&2
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then printf '### events-deploy falhou\n%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"; fi
  exit 1
}
wrangler() { "${WRANGLER_CMD[@]}" "$@"; }

# 1a. Secrets presentes (só os nomes aparecem na mensagem).
REQUIRED=(CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID EVENTS_TOKEN DASHBOARD_PASSWORD)
missing=()
for name in "${REQUIRED[@]}"; do
  if [[ -z "${!name:-}" ]]; then missing+=("$name"); fi
done
if (( ${#missing[@]} > 0 )); then
  fail "faltam secrets do repositório: ${missing[*]}. Grave com: gh secret set <NOME> (README, \"Publicar\")."
fi
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
  for name in "${REQUIRED[@]}"; do printf '::add-mask::%s\n' "${!name}"; done
fi

# 1b. Subdomínio workers.dev da conta. Sem ele o `wrangler deploy` pergunta se deve
# registrar um e, sem TTY, falha; aqui a falha vem antes e com o caminho da correção.
sub_json="$(printf 'header = "Authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN" |
  curl -sS --max-time 30 -K - "$CF_API_BASE/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" 2>&1)" \
  || fail "não consegui consultar o subdomínio workers.dev (rede/API): ${sub_json:0:200}"
sub_status="$(SUB_JSON="$sub_json" node -e '
  let j; try { j = JSON.parse(process.env.SUB_JSON); } catch { console.log("invalid"); process.exit(0); }
  const codes = (j.errors || []).map((e) => e.code);
  if (j.success && j.result && j.result.subdomain) console.log("ok " + j.result.subdomain);
  else if (codes.includes(10007)) console.log("missing");
  else if (codes.some((c) => c === 10000 || c === 9109 || c === 6003 || c === 1000)) console.log("auth " + codes.join(","));
  else console.log("error " + (codes.join(",") || "sem-codigo"));
')"
case "$sub_status" in
  ok\ *) subdomain="${sub_status#ok }"; log "subdomínio workers.dev: $subdomain" ;;
  missing) fail "a conta não tem subdomínio workers.dev. Abra uma vez Workers & Pages no painel (https://dash.cloudflare.com/ → Workers & Pages) para registrar o subdomínio e rode o workflow de novo." ;;
  auth\ *) fail "o token da Cloudflare foi recusado ao ler o subdomínio workers.dev (códigos ${sub_status#auth }). Confira CLOUDFLARE_API_TOKEN (Workers Scripts: Edit, D1: Edit) e CLOUDFLARE_ACCOUNT_ID." ;;
  *) fail "resposta inesperada ao ler o subdomínio workers.dev (${sub_status})." ;;
esac

# 1c. A URL versionada (events/config/events-url.txt, lida pelos workflows que enviam
# eventos) tem de ser exatamente a que este deploy vai publicar: senão o Worker sobe num
# lugar e os eventos vão para outro.
worker_name="$(sed -n 's/^name *= *"\(.*\)"/\1/p' wrangler.toml | head -1)"
[[ -n "$worker_name" ]] || fail "não achei name = \"...\" no wrangler.toml."
expected_url="https://${worker_name}.${subdomain}.workers.dev"
url_rc=0
file_url="$(bash "$EVENTS_URL_SCRIPT" 2>/dev/null)" || url_rc=$?
case "$url_rc" in
  0) [[ "$file_url" == "$expected_url" ]] \
       || fail "events/config/events-url.txt diz $file_url, mas este deploy publica em $expected_url. Corrija o arquivo (ou o name do wrangler.toml) e commite antes de publicar." ;;
  3) fail "events/config/events-url.txt ainda é placeholder. Troque a última linha por $expected_url e commite; os workflows passam a enviar eventos para lá e o deploy publica no mesmo lugar." ;;
  *) fail "events/config/events-url.txt tem uma URL inválida. Use $expected_url e commite." ;;
esac
log "URL da base confere com o arquivo: $expected_url"

# 2. D1 por nome; cria se não existir.
d1_id() {
  local out
  out="$(wrangler d1 list --json)" || return 1
  D1_JSON="$out" node -e '
    const raw = process.env.D1_JSON; const i = raw.indexOf("[");
    if (i < 0) process.exit(2);
    const db = JSON.parse(raw.slice(i)).find((d) => d.name === process.argv[1]);
    if (db) console.log(db.uuid);
  ' "$D1_NAME"
}
db_id="$(d1_id)" || fail "wrangler d1 list falhou (confira a permissão D1: Edit do token)."
if [[ -z "$db_id" ]]; then
  log "D1 \"$D1_NAME\" não existe: criando"
  wrangler d1 create "$D1_NAME" || fail "wrangler d1 create $D1_NAME falhou."
  db_id="$(d1_id)" || fail "wrangler d1 list falhou depois de criar o D1."
  [[ -n "$db_id" ]] || fail "o D1 \"$D1_NAME\" foi criado mas não aparece em wrangler d1 list."
else
  log "D1 \"$D1_NAME\" já existe"
fi
[[ "$db_id" =~ ^[0-9a-fA-F-]{36}$ ]] || fail "id de D1 inesperado: $db_id"
log "D1 id: $db_id"
sed -i.bak "s/^database_id = .*/database_id = \"$db_id\"/" wrangler.toml && rm -f wrangler.toml.bak

# 3. Migrações.
wrangler d1 migrations apply "$D1_NAME" --remote || fail "migrações do D1 falharam."

# 4. Secrets do Worker (valor por stdin; sem TTY o wrangler cria o Worker se ainda não existir).
for name in EVENTS_TOKEN DASHBOARD_PASSWORD; do
  printf '%s' "${!name}" | wrangler secret put "$name" >/dev/null || fail "wrangler secret put $name falhou."
  log "secret $name gravado no Worker"
done

# 5. Deploy.
wrangler deploy | tee deploy.log
url="$(grep -Eo 'https://[^ ]+workers\.dev' deploy.log | head -1 || true)"
log "Worker publicado ${url}"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo "### Worker publicado"
    echo "D1: $D1_NAME ($db_id)"
    if [[ -n "$url" ]]; then
      echo "URL: $url"
    fi
  } >> "$GITHUB_STEP_SUMMARY"
fi
