#!/usr/bin/env bash
# Instala as ferramentas dos gates com versões fixadas (Linux x86_64, usado no
# GitHub Actions). O diretório é cacheado pelo actions/cache com chave = hash
# deste arquivo: mudou versão, muda o cache.
# Localmente (macOS): brew install gitleaks trivy conftest kubeconform syft semgrep
# Uso: scripts/install-tools.sh            # todas
#      scripts/install-tools.sh conftest   # só as listadas (o e2e só precisa do conftest)
set -euo pipefail
ONLY=" $* "
want() { [[ "$ONLY" == "  " || "$ONLY" == *" $1 "* ]]; }

GITLEAKS_VERSION=8.30.1
TRIVY_VERSION=0.77.0
CONFTEST_VERSION=0.71.1
KUBECONFORM_VERSION=0.8.0
SYFT_VERSION=1.57.2
SEMGREP_VERSION=1.188.0

DIR="${TOOLS_DIR:-$HOME/.cache/esteira-tools}"
BIN="$DIR/bin"
mkdir -p "$BIN"

fetch() { # url binário
  local url="$1" name="$2"
  want "$name" || return 0
  if [[ -x "$BIN/$name" ]]; then return 0; fi
  echo "instalando $name"
  curl -fsSL "$url" | tar -xz -C "$BIN" "$name"
  chmod +x "$BIN/$name"
}

fetch "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" gitleaks
fetch "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz" trivy
fetch "https://github.com/open-policy-agent/conftest/releases/download/v${CONFTEST_VERSION}/conftest_${CONFTEST_VERSION}_Linux_x86_64.tar.gz" conftest
fetch "https://github.com/yannh/kubeconform/releases/download/v${KUBECONFORM_VERSION}/kubeconform-linux-amd64.tar.gz" kubeconform
fetch "https://github.com/anchore/syft/releases/download/v${SYFT_VERSION}/syft_${SYFT_VERSION}_linux_amd64.tar.gz" syft

if want semgrep && [[ ! -x "$DIR/venv/bin/semgrep" ]]; then
  echo "instalando semgrep $SEMGREP_VERSION"
  python3 -m venv "$DIR/venv"
  "$DIR/venv/bin/pip" install --quiet "semgrep==${SEMGREP_VERSION}"
fi
if want semgrep; then ln -sf "$DIR/venv/bin/semgrep" "$BIN/semgrep"; fi

if [[ -n "${GITHUB_PATH:-}" ]]; then echo "$BIN" >> "$GITHUB_PATH"; fi
if want gitleaks; then "$BIN/gitleaks" version; fi
if want conftest; then "$BIN/conftest" --version | head -1; fi
