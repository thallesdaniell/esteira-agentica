#!/usr/bin/env bash
# Confere argocd/ (e o conjunto deploy/ + argocd/) com a MESMA política do G7
# antes de instalar qualquer coisa no cluster. Chamado pelo bootstrap.sh e pelo
# e2e.sh: um AppProject sem a chave do release (o PR #11) ou uma Application
# fora de env/sandbox nunca chega a ser registrado.
#   AppProject: signatureKeys = exatamente a chave do release (policy/data/argocd.json)
#   Application: targetRevision env/sandbox, repo deste projeto, project sandbox
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v conftest >/dev/null 2>&1; then
  echo "ERRO: conftest é obrigatório para conferir argocd/ antes de instalar (brew install conftest, ou scripts/install-tools.sh conftest)" >&2
  exit 1
fi

fail=0
out="$(conftest test argocd/ --policy policy/ --data policy/data --no-color 2>&1)" || fail=1
out2="$(conftest test deploy/ argocd/ --combine --namespace presence --policy policy/ --data policy/data --no-color 2>&1)" || fail=1
if [[ "$fail" == "1" ]]; then
  {
    echo "ERRO: argocd/ não passa na política do G7 (policy/argocd.rego); nada foi instalado."
    echo "      O cluster só pode confiar na chave do release e seguir env/sandbox."
    printf '%s\n%s\n' "$out" "$out2" | grep -E '^(FAIL|ERR)' | sed 's/^/      /'
  } >&2
  exit 1
fi
echo "argocd/ conferido com a política do G7: AppProject só com a chave do release, Application em env/sandbox"
