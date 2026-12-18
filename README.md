# esteira-agentica

Modelo de referência de uma esteira de CI/CD agêntica. **Entrega 1: gates determinísticos.**
Só gates determinísticos decidem se o deploy sai ou fica bloqueado. A IA entra nas próximas entregas,
e só nas exceções.

- App: serviço HTTP em Node.js 22 sem framework (`GET /`, `/healthz`, `/metrics`; `FAULT_RATE` injeta 500).
- CI: GitHub Actions com os gates G1 a G8 ([catálogo completo](docs/gates.md)).
- CD: GitOps com Argo CD, canary com Argo Rollouts e análise via Prometheus (G9), tudo num cluster kind.
- Registro: cada deploy vira um GitHub Deployment (`sandbox`), fonte das métricas [DORA](docs/dora.md).
- Aprendizado: cada gate e cada deploy viram uma linha JSON no branch `learning-data`.

## Fluxo

```mermaid
flowchart LR
  dev[PR] --> prwf["pr.yml<br/>G1-G7 + W3<br/>status por gate, comentário, summary"]
  prwf -->|merge| main[(main)]
  main --> rel["release.yml<br/>(ponto de bloqueio)"]
  rel --> g17["G1-G7 de novo"]
  rel --> img["build da imagem<br/>G8 Trivy, W1 SBOM, W2 tamanho"]
  g17 & img -->|todos bloqueantes ok| push["push GHCR<br/>tag = SHA"]
  push --> commit["commit do tag<br/>em deploy/"]
  commit --> argo["Argo CD<br/>auto-sync"]
  argo --> canary["Argo Rollouts<br/>20% → 50% → 100%"]
  canary -->|"G9: erro ≤ 5% e /healthz ok"| ok["Deployment success"]
  canary -->|"G9 falhou"| rb["abort + rollback<br/>Deployment failure"]
  g17 & img -.->|algum falhou| stop["nada muda em deploy/"]
  ok & rb --> dora["dora.yml → docs/dora.md"]
  prwf & rel & canary -.-> ld[("branch learning-data")]
```

Sem branch protection (repositório privado em conta gratuita, a API devolve 403), o **release** é
quem bloqueia: ele roda de novo todos os gates e só commita o novo tag em `deploy/` se todos passarem.
Detalhes em [docs/gates.md](docs/gates.md#onde-fica-o-ponto-de-bloqueio).

## Catálogo resumido

| Gate | Verifica | Critério | Bloqueia em |
|---|---|---|---|
| G1 | build e testes | `node --test` 100% passando | PR, release |
| G2 | lint | eslint sem erro | PR, release |
| G3 | cobertura | linhas >= 80% | PR, release |
| G4 | SAST | Semgrep sem ERROR | PR, release |
| G5 | dependências | `npm audit --audit-level=high` limpo | PR, release |
| G6 | segredos | gitleaks sem achados | PR, release |
| G7 | manifests e política | kubeconform válido + OPA (limits, runAsNonRoot, sem latest) | PR, release |
| G8 | imagem | Trivy sem CRITICAL/HIGH com correção | release |
| G9 | canary | erro <= 5% e `/healthz` ok em cada passo | deploy (rollback automático) |
| W1, W2, W3 | SBOM, tamanho > 150 MB, licenças | só avisam | n/a |

Evidência: `gates-report/<gate>.json` ([schema](docs/evidence-schema.md)) em artifact, job summary,
comentário no PR e commit status por gate. Dados de aprendizado: [docs/learning-data.md](docs/learning-data.md).

## Rodar os gates localmente

```bash
brew install node@22 gitleaks trivy conftest kubeconform syft semgrep   # Linux: scripts/install-tools.sh
npm ci
npm run gates                 # G1-G7 + W3; evidência em gates-report/
node scripts/gate.js check    # sai com 1 se algum bloqueante falhou
docker build -t ghcr.io/thallesdaniell/esteira-agentica:$(git rev-parse HEAD) .
node scripts/gate.js run G8 W1 W2 --image ghcr.io/thallesdaniell/esteira-agentica:$(git rev-parse HEAD)
```

## Subir o sandbox (kind + Argo CD + Argo Rollouts + Prometheus)

Pré-requisitos: Docker. O script instala `kind`, `kubectl` e `helm` em `.tools/bin` se faltarem.

```bash
export GH_TOKEN=<token>        # ver "Token" abaixo; NUNCA commite
./scripts/bootstrap.sh         # Argo CD passa a acompanhar deploy/ da main
kubectl -n sandbox get rollout web -w
kubectl get --raw /api/v1/namespaces/sandbox/services/web:80/proxy/   # versão servida
```

**Token.** O repositório e as imagens do GHCR são privados. O `bootstrap.sh` lê o token do ambiente
(`GITHUB_TOKEN` ou `GH_TOKEN`; `GHCR_TOKEN` e `GITOPS_TOKEN` sobrescrevem cada uso) e cria só dentro
do cluster kind:
- o Secret `ghcr-pull` (imagePullSecret, namespace `sandbox`), usado para puxar a imagem;
- o Secret de repositório do Argo CD, usado para ler `deploy/`.

O token precisa de `contents:read` e `packages:read`. Um PAT clássico com `repo` + `read:packages`
serve, assim como um fine-grained com Contents (read) e acesso ao pacote. O token padrão do `gh auth login`
**não** tem `read:packages`; rode `gh auth refresh -s read:packages`. No Actions o workflow usa o
`GITHUB_TOKEN` do próprio run (`packages: read`), que expira quando o job termina. Nada é gravado no repositório.

Apagar o sandbox: `kind delete cluster --name esteira`.

## E2E (o mesmo bootstrap, no Actions)

[`e2e-cluster.yml`](.github/workflows/e2e-cluster.yml) roda `scripts/e2e.sh`:
- **canary**: sobe a versão estável (`base_ref`), troca o Argo CD para o alvo e espera 20%, 50% e 100% com análise. É chamado automaticamente pelo release depois do commit do tag.
- **incident**: publica `incident/<run>` com `FAULT_RATE` alto e espera abort + rollback.
- **smoke**: só sobe e confere Healthy (push na `main` que mexa na infraestrutura do sandbox).

Localmente: `SCENARIO=canary TARGET_REF=main ./scripts/e2e.sh`.

## Simular falha de gate

```bash
git switch -c demo/gate-vermelho
# teste quebrado (G1):
sed -i '' "s/assert.equal(res.status, 200);/assert.equal(res.status, 201);/" test/app.test.js
# segredo de exemplo (G6): chave com formato AWS, inventada e inválida
# (a chave "...EXAMPLE" da documentação da AWS está na allowlist do gitleaks e não dispara)
printf 'AWS_ACCESS_KEY_ID=AKIA%s\n' "Q3EGRK7ZPLW2MN4X" > exemplo.env
git add exemplo.env
git commit -am "demo: quebra G1 e G6" && git push -u origin HEAD && gh pr create --fill
```

O PR fica com `gate/G1` e `gate/G6` vermelhos, um comentário com a tabela de gates e o job `gates / G1-G7`
falhando. Se alguém fizer merge mesmo assim, o release reprova nos mesmos gates e `deploy/` não muda.

## Simular incidente com rollback

Actions → **e2e-cluster** → Run workflow → `scenario: incident`, `fault_rate: 0.6`. Ou:

```bash
gh workflow run e2e-cluster.yml -f scenario=incident -f fault_rate=0.6
```

O canary com 60% de erro reprova na primeira análise (20%). O Argo Rollouts aborta e volta 100% para a
versão estável, e o GitHub Deployment fica `failure` (`rollback: ...`). O próximo deploy com sucesso
fecha o incidente, e esse intervalo é o tempo de recuperação no DORA.

## DORA

[`dora.yml`](.github/workflows/dora.yml) roda todo dia (e sob demanda) `scripts/dora.js`, que lê os
GitHub Deployments do ambiente `sandbox` e os runs do Actions e regenera
[docs/dora.md](docs/dora.md) e [docs/dora.json](docs/dora.json):
- frequência de deploy;
- lead time (primeiro commit do PR até o deploy com sucesso);
- taxa de falha em mudanças ((failure + rollback) / total);
- tempo de recuperação (do primeiro failure até o próximo success).

Para rodar à mão: `GITHUB_REPOSITORY=thallesdaniell/esteira-agentica GH_TOKEN=$(gh auth token) node scripts/dora.js`.

## Minutos de Actions

Conta gratuita, repositório privado: 2.000 min/mês. O GitHub cobra cada job arredondado para cima
em minutos. Medição real (ver [runs](https://github.com/thallesdaniell/esteira-agentica/actions)):

<!-- minutos:inicio -->
| Execução | Jobs | Minutos faturados (medidos) |
|---|---|---|
| `pr` (gates G1-G7) | 1 | _a medir_ |
| `release` (gates + imagem/G8 + promote + e2e canary) | 4 | _a medir_ |
| `e2e-cluster` incident (manual) | 1 | _a medir_ |
| `dora` (diário) | 1 | _a medir_ |
<!-- minutos:fim -->

Economias aplicadas: um job só para G1-G7 (em vez de um por gate); cache de npm, das ferramentas dos gates,
do banco do Trivy, das camadas Docker (`type=gha`) e dos charts Helm; e2e só manual, chamado pelo release
ou em push que mexa na infraestrutura; release ignora mudanças só em docs.

## Estrutura

```
src/                 app (server, handler, métricas)
test/                testes (node --test), incluindo os scripts da esteira
scripts/             gate.js, gates-catalog.js, learning-append.js, dora.js, record-deployment.js,
                     bootstrap.sh, e2e.sh, install-tools.sh; lógica pura em scripts/lib/
deploy/              manifests aplicados pelo Argo CD (Rollout, Services, AnalysisTemplate, loadgen)
argocd/              Application registrada pelo bootstrap
cluster/             values dos charts (Argo CD, Rollouts, Prometheus)
policy/              política OPA do G7 + testes
docs/                gates.md, evidence-schema.md, learning-data.md, dora.md
```

## Próximas entregas

- **Entrega 2: IA nas exceções.** Um agente lê o JSON de evidência ([schema](docs/evidence-schema.md))
  quando um gate falha, explica a causa, propõe a correção ou abre um PR. Os gates continuam sendo
  quem decide; a IA não libera deploy.
- **Entrega 3: incidente e aprendizado.** No rollback do G9, um agente correlaciona `analysis_steps`,
  métricas e o diff da mudança, redige o pós-incidente e usa o histórico do branch `learning-data`
  (assinaturas de erro recorrentes, reruns, testes instáveis) para sugerir melhorias na própria esteira.
