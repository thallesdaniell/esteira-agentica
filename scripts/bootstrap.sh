#!/usr/bin/env bash
# Sobe o sandbox completo: kind + Argo CD + Argo Rollouts + Prometheus e
# registra a Application "web" apontando para deploy/ do branch env/sandbox.
# É o MESMO script usado localmente e pelo workflow e2e-cluster.yml.
#
# Verificação de assinatura (GPG): a chave pública do release
# (argocd/release-signing-key.asc) vai para o argocd-gpg-keys-cm (o repo server
# importa) e o AppProject "sandbox" (argocd/project.yaml) lista o keyID em
# signatureKeys. Commit sem essa assinatura não sincroniza.
#
# Antes de instalar, scripts/check-argocd.sh roda a política do G7 sobre
# argocd/ (AppProject com exatamente a chave do release, Application em
# env/sandbox no project sandbox, repo deste projeto) e aborta se divergir.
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
#   TARGET_REVISION           branch/tag/SHA que o Argo CD acompanha (padrão: env/sandbox).
#   RELEASE_PUBKEY_FILE       chave pública confiável (padrão argocd/release-signing-key.asc).
#                             Precisa ser a mesma do keyID em argocd/project.yaml; outro
#                             arquivo só com ALLOW_TEST_KEY=1 (teste local com chave própria).
#   EXTRA_GPG_KEY_FILE        chave pública ADICIONAL confiável só neste cluster (usada pelo
#                             cenário incident do e2e, que assina com chave efêmera).
#   CLUSTER_NAME              nome do cluster kind (padrão: esteira).
#   REPO_URL                  URL https do repositório GitOps.
#   SKIP_APP=1                não registra a Application (útil para testes).
#   SKIP_ARGOCD=1             só Argo Rollouts + Prometheus (o G10, scripts/g10.sh, aplica
#                             deploy/ direto com kubectl: prova o G9, não o GitOps).
#   SKIP_POLICY_CHECK=1       NÃO roda scripts/check-argocd.sh. Só para o G10 em modo de
#                             defesa em profundidade (G10_SKIP_G7=1): instalar uma
#                             configuração que o G7 reprovaria e provar que o G10 também
#                             reprova. Nunca usado pelo release.
set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-esteira}"
REPO_URL="${REPO_URL:-https://github.com/thallesdaniell/esteira-agentica.git}"
TARGET_REVISION="${TARGET_REVISION:-env/sandbox}"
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
RELEASE_PUBKEY_FILE="${RELEASE_PUBKEY_FILE:-$ROOT/argocd/release-signing-key.asc}"
EXTRA_GPG_KEY_FILE="${EXTRA_GPG_KEY_FILE:-}"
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
  need gpg || { echo "gpg é obrigatório (lê o keyID da chave pública do release)" >&2; exit 1; }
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
  if kind get clusters 2>/dev/null | grep -x "$CLUSTER_NAME" >/dev/null; then
    log "cluster kind '$CLUSTER_NAME' já existe"
  else
    log "criando cluster kind '$CLUSTER_NAME'"
    kind create cluster --name "$CLUSTER_NAME" --wait 120s
  fi
  kubectl config use-context "kind-$CLUSTER_NAME" >/dev/null
}

key_id() { # keyID longo (16 hex) da chave pública ASCII
  gpg --batch --with-colons --show-keys "$1" 2>/dev/null | awk -F: '/^pub/ {print $5; exit}'
}

resolve_keys() {
  RELEASE_KEY_ID="$(key_id "$RELEASE_PUBKEY_FILE")"
  [[ -n "$RELEASE_KEY_ID" ]] || { echo "chave pública inválida: $RELEASE_PUBKEY_FILE" >&2; exit 1; }
  PROJECT_KEY_ID="$(awk '/keyID:/ {print $NF; exit}' "$ROOT/argocd/project.yaml")"
  if [[ "$RELEASE_KEY_ID" != "$PROJECT_KEY_ID" ]]; then
    if [[ "${ALLOW_TEST_KEY:-0}" != "1" ]]; then
      echo "a chave $RELEASE_PUBKEY_FILE ($RELEASE_KEY_ID) não é a do AppProject ($PROJECT_KEY_ID)" >&2
      exit 1
    fi
    echo "AVISO: ALLOW_TEST_KEY=1: o AppProject vai confiar na chave de TESTE $RELEASE_KEY_ID" >&2
  fi
  GPG_SET=(--set-file "configs.gpg.keys.${RELEASE_KEY_ID}=${RELEASE_PUBKEY_FILE}")
  EXTRA_KEY_ID=""
  if [[ -n "$EXTRA_GPG_KEY_FILE" ]]; then
    EXTRA_KEY_ID="$(key_id "$EXTRA_GPG_KEY_FILE")"
    echo "AVISO: chave adicional $EXTRA_KEY_ID confiável SÓ neste cluster (EXTRA_GPG_KEY_FILE)" >&2
    GPG_SET+=(--set-file "configs.gpg.keys.${EXTRA_KEY_ID}=${EXTRA_GPG_KEY_FILE}")
  fi
}

install_platform() {
  local p1=""
  if [[ "${SKIP_ARGOCD:-0}" == "1" ]]; then
    log "SKIP_ARGOCD=1: instalando só Argo Rollouts e Prometheus (em paralelo)"
  else
    log "instalando Argo CD (chave GPG do release: $RELEASE_KEY_ID), Argo Rollouts e Prometheus (em paralelo)"
    helm upgrade --install argocd argo-cd --repo https://argoproj.github.io/argo-helm \
      --version "$ARGOCD_CHART_VERSION" -n argocd --create-namespace \
      -f "$ROOT/cluster/values-argocd.yaml" "${GPG_SET[@]}" --wait --timeout 10m &
    p1=$!
  fi
  helm upgrade --install argo-rollouts argo-rollouts --repo https://argoproj.github.io/argo-helm \
    --version "$ROLLOUTS_CHART_VERSION" -n argo-rollouts --create-namespace \
    -f "$ROOT/cluster/values-rollouts.yaml" --wait --timeout 10m &
  local p2=$!
  helm upgrade --install prometheus prometheus --repo https://prometheus-community.github.io/helm-charts \
    --version "$PROMETHEUS_CHART_VERSION" -n monitoring --create-namespace \
    -f "$ROOT/cluster/values-prometheus.yaml" --wait --timeout 10m &
  local p3=$!
  if [[ -n "$p1" ]]; then wait "$p1"; fi
  wait $p2 && wait $p3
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

  if [[ "${SKIP_ARGOCD:-0}" == "1" ]]; then return 0; fi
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

register_project() {
  log "registrando AppProject sandbox (signatureKeys: $RELEASE_KEY_ID${EXTRA_KEY_ID:+ + $EXTRA_KEY_ID})"
  sed -e "s#keyID: .*#keyID: ${RELEASE_KEY_ID}#" \
      -e "s#- https://github.com/.*#- ${REPO_URL}#" \
      "$ROOT/argocd/project.yaml" | kubectl apply -f -
  if [[ -n "$EXTRA_KEY_ID" ]]; then
    kubectl -n argocd patch appproject sandbox --type json \
      -p "[{\"op\":\"add\",\"path\":\"/spec/signatureKeys/-\",\"value\":{\"keyID\":\"$EXTRA_KEY_ID\"}}]" >/dev/null
  fi
}

wait_gpg_keys() {
  # o repo server importa o argocd-gpg-keys-cm de forma assíncrona; sem a chave
  # no keyring, até um commit bem assinado apareceria como "não assinado"
  log "aguardando o repo server do Argo CD importar a chave $RELEASE_KEY_ID"
  for _ in $(seq 1 30); do
    if kubectl -n argocd exec deploy/argocd-repo-server -c repo-server -- \
        env GNUPGHOME=/app/config/gpg/keys gpg --list-keys --with-colons 2>/dev/null | grep "$RELEASE_KEY_ID" >/dev/null; then
      log "chave $RELEASE_KEY_ID no keyring do repo server"; return 0
    fi
    sleep 4
  done
  echo "AVISO: não confirmei a chave no repo server (seguindo; o Argo CD tenta de novo)" >&2
}

register_app() {
  [[ "${SKIP_APP:-0}" == "1" ]] && return 0
  log "registrando Application web (project=sandbox, targetRevision=$TARGET_REVISION)"
  sed -e "s#targetRevision: env/sandbox#targetRevision: ${TARGET_REVISION}#" \
      -e "s#repoURL: .*#repoURL: ${REPO_URL}#" \
      "$ROOT/argocd/application.yaml" | kubectl apply -f -
}

if [[ "${SKIP_POLICY_CHECK:-0}" == "1" ]]; then
  echo "AVISO: SKIP_POLICY_CHECK=1: argocd/ e cluster/ NÃO foram conferidos com o G7 (modo de defesa em profundidade do G10)" >&2
else
  "$ROOT/scripts/check-argocd.sh"
fi
ensure_tools
[[ "${SKIP_ARGOCD:-0}" == "1" ]] || resolve_keys
create_cluster
install_platform
configure_secrets
if [[ "${SKIP_ARGOCD:-0}" != "1" ]]; then
  register_project
  wait_gpg_keys
  register_app
fi
log "sandbox pronto. Acompanhe com: kubectl -n $APP_NAMESPACE get rollout web -w"
