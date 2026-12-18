#!/usr/bin/env bash
# Sobe o sandbox completo: kind + Argo CD + Argo Rollouts + Prometheus e
# registra a Application "web" apontando para deploy/ deste repositório.
# É o MESMO script usado localmente e pelo workflow e2e-cluster.yml.
#
# Variáveis de ambiente:
#   GITHUB_TOKEN ou GH_TOKEN  token para (a) o Argo CD ler o repo privado e
#                             (b) o kubelet puxar a imagem privada do GHCR.
#                             Precisa de contents:read + packages:read
#                             (PAT clássico: escopos repo e read:packages).
#                             Nunca é gravado em disco no repositório: vira
#                             Secret só dentro do cluster kind.
#   GHCR_TOKEN / GITOPS_TOKEN sobrescrevem o token para cada uso, se preciso.
#   GHCR_USER                 usuário do GHCR (padrão: dono do repo).
#   TARGET_REVISION           branch/tag/SHA que o Argo CD acompanha (padrão: main).
#   CLUSTER_NAME              nome do cluster kind (padrão: esteira).
#   REPO_URL                  URL https do repositório GitOps.
#   SKIP_APP=1                não registra a Application (útil para testes).
set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-esteira}"
REPO_URL="${REPO_URL:-https://github.com/thallesdaniell/esteira-agentica.git}"
TARGET_REVISION="${TARGET_REVISION:-main}"
TOKEN="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
GHCR_TOKEN="${GHCR_TOKEN:-$TOKEN}"
GITOPS_TOKEN="${GITOPS_TOKEN:-$TOKEN}"
GHCR_USER="${GHCR_USER:-thallesdaniell}"
APP_NAMESPACE=sandbox

# Versões fixadas (atualize junto com o README).
KIND_VERSION="v0.33.0"
ARGOCD_CHART_VERSION="10.20.12"     # Argo CD v3.6.6
ROLLOUTS_CHART_VERSION="2.44.1"     # Argo Rollouts v1.11.0
PROMETHEUS_CHART_VERSION="31.3.1"   # Prometheus v3.17.0

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools/bin"
export PATH="$TOOLS:$PATH"

log() { printf '\n==> %s\n' "$*"; }

need() { command -v "$1" >/dev/null 2>&1; }

os_arch() {
  local os arch
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m)"
  case "$arch" in x86_64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac
  echo "$os-$arch"
}

ensure_tools() {
  mkdir -p "$TOOLS"
  need docker || { echo "docker é obrigatório" >&2; exit 1; }
  if ! need kind || [[ "$(kind version 2>/dev/null | awk '{print $2}')" != "$KIND_VERSION" ]]; then
    log "instalando kind $KIND_VERSION em .tools/bin"
    curl -fsSLo "$TOOLS/kind" "https://kind.sigs.k8s.io/dl/${KIND_VERSION}/kind-$(os_arch)"
    chmod +x "$TOOLS/kind"
  fi
  if ! need kubectl; then
    log "instalando kubectl em .tools/bin"
    local v; v="$(curl -fsSL https://dl.k8s.io/release/stable.txt)"
    curl -fsSLo "$TOOLS/kubectl" "https://dl.k8s.io/release/${v}/bin/$(os_arch | tr - /)/kubectl"
    chmod +x "$TOOLS/kubectl"
  fi
  if ! need helm; then
    log "instalando helm em .tools/bin"
    curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | HELM_INSTALL_DIR="$TOOLS" USE_SUDO=false bash
  fi
}

create_cluster() {
  if kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME"; then
    log "cluster kind '$CLUSTER_NAME' já existe"
  else
    log "criando cluster kind '$CLUSTER_NAME'"
    kind create cluster --name "$CLUSTER_NAME" --wait 120s
  fi
  kubectl config use-context "kind-$CLUSTER_NAME" >/dev/null
}

install_platform() {
  log "instalando Argo CD, Argo Rollouts e Prometheus (em paralelo)"
  helm upgrade --install argocd argo-cd --repo https://argoproj.github.io/argo-helm \
    --version "$ARGOCD_CHART_VERSION" -n argocd --create-namespace \
    -f "$ROOT/cluster/values-argocd.yaml" --wait --timeout 10m &
  local p1=$!
  helm upgrade --install argo-rollouts argo-rollouts --repo https://argoproj.github.io/argo-helm \
    --version "$ROLLOUTS_CHART_VERSION" -n argo-rollouts --create-namespace \
    -f "$ROOT/cluster/values-rollouts.yaml" --wait --timeout 10m &
  local p2=$!
  helm upgrade --install prometheus prometheus --repo https://prometheus-community.github.io/helm-charts \
    --version "$PROMETHEUS_CHART_VERSION" -n monitoring --create-namespace \
    -f "$ROOT/cluster/values-prometheus.yaml" --wait --timeout 10m &
  local p3=$!
  wait $p1 && wait $p2 && wait $p3
}

configure_secrets() {
  kubectl create namespace "$APP_NAMESPACE" --dry-run=client -o yaml | kubectl apply -f - >/dev/null

  if [[ -n "$GHCR_TOKEN" ]]; then
    log "criando imagePullSecret ghcr-pull (token vindo do ambiente, não do repositório)"
    kubectl -n "$APP_NAMESPACE" create secret docker-registry ghcr-pull \
      --docker-server=ghcr.io --docker-username="$GHCR_USER" --docker-password="$GHCR_TOKEN" \
      --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  else
    echo "AVISO: sem GHCR_TOKEN/GITHUB_TOKEN: imagens privadas do GHCR não poderão ser puxadas" >&2
    echo "       (use 'kind load docker-image' para imagens locais)." >&2
  fi

  if [[ -n "$GITOPS_TOKEN" ]]; then
    log "registrando credencial do repositório GitOps no Argo CD"
    kubectl -n argocd create secret generic repo-esteira \
      --from-literal=type=git --from-literal=url="$REPO_URL" \
      --from-literal=username=x-access-token --from-literal=password="$GITOPS_TOKEN" \
      --dry-run=client -o yaml \
      | kubectl label --local -f - argocd.argoproj.io/secret-type=repository -o yaml \
      | kubectl apply -f - >/dev/null
  else
    echo "AVISO: sem token: o Argo CD não conseguirá ler o repositório privado." >&2
  fi
}

register_app() {
  [[ "${SKIP_APP:-0}" == "1" ]] && return 0
  log "registrando Application web (targetRevision=$TARGET_REVISION)"
  sed -e "s#targetRevision: main#targetRevision: ${TARGET_REVISION}#" \
      -e "s#repoURL: .*#repoURL: ${REPO_URL}#" \
      "$ROOT/argocd/application.yaml" | kubectl apply -f -
}

ensure_tools
create_cluster
install_platform
configure_secrets
register_app
log "sandbox pronto. Acompanhe com: kubectl -n $APP_NAMESPACE get rollout web -w"
