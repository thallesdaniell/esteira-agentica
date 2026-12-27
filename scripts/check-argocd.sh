#!/usr/bin/env bash
# Confere argocd/, cluster/ (e o conjunto deploy/ + argocd/) com a MESMA política
# do G7 antes de instalar qualquer coisa no cluster. Chamado pelo bootstrap.sh
# (e por isso pelo e2e.sh e pelo g10.sh): um AppProject sem a chave do release
# (PR #11), uma Application fora de env/sandbox ou values do Prometheus/Argo
# Rollouts diferentes do canônico (PR #15) nunca chegam a ser instalados.
#   argocd/:  Application e AppProject IGUAIS a policy/data/argocd.json (lista branca)
#   cluster/: values dos charts IGUAIS a policy/data/cluster.json (lista branca)
#   argocd/release-signing-key.asc: fingerprint = release_key.fingerprint (chave da rotação atual)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v conftest >/dev/null 2>&1; then
  echo "ERRO: conftest é obrigatório para conferir argocd/ e cluster/ antes de instalar (brew install conftest, ou scripts/install-tools.sh conftest)" >&2
  exit 1
fi

fail=0
out="$(conftest test argocd/ --policy policy/ --data policy/data --no-color 2>&1)" || fail=1
out2="$(conftest test deploy/ argocd/ --combine --namespace presence --policy policy/ --data policy/data --no-color 2>&1)" || fail=1
out3="$(conftest test cluster/ --combine --namespace cluster --policy policy/ --data policy/data --no-color 2>&1)" || fail=1

# a chave pública que vai para o argocd-gpg-keys-cm é a da rotação atual
want_fpr="$(node -e 'console.log(require(process.argv[1]).argocd.release_key.fingerprint)' "$ROOT/policy/data/argocd.json" 2>/dev/null || true)"
got_fpr=""
if command -v gpg >/dev/null 2>&1; then
  got_fpr="$(gpg --batch --with-colons --show-keys "$ROOT/argocd/release-signing-key.asc" 2>/dev/null | awk -F: '/^fpr/ {print $10; exit}')"
fi
out4=""
if [[ -z "$want_fpr" || "$got_fpr" != "$want_fpr" ]]; then
  fail=1
  out4="FAIL - argocd/release-signing-key.asc: fingerprint ${got_fpr:-<ilegível ou gpg ausente>}; policy/data/argocd.json exige ${want_fpr:-<ausente>} (rotação da chave do release, docs/gates.md)"
fi

if [[ "$fail" == "1" ]]; then
  {
    echo "ERRO: argocd/ ou cluster/ não passa na política do G7 (policy/argocd.rego, policy/cluster/); nada foi instalado."
    echo "      O cluster só pode confiar na chave do release, seguir env/sandbox e usar os values canônicos."
    printf '%s\n%s\n%s\n%s\n' "$out" "$out2" "$out3" "$out4" | grep -E '^(FAIL|ERR)' | sed 's/^/      /'
  } >&2
  exit 1
fi
echo "argocd/ e cluster/ conferidos com a política do G7: AppProject só com a chave do release (${want_fpr: -16}), Application em env/sandbox, values canônicos"
