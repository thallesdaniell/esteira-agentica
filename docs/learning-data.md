# Dados de aprendizado (branch `learning-data`)

> Desde a Entrega 1.5 os mesmos fatos vão também para a base de eventos ([events.md](events.md)),
> que alimenta o dashboard. O `learning-data` continua sendo gravado em paralelo: o DORA da fonte
> GitHub Deployments (`applyLearning`) e as marcações `simulated` do QA dependem dele.

Cada resultado de gate e cada desfecho de deploy vira **uma linha JSON**, append-only, no branch
órfão `learning-data`. Não há IA nesta entrega. Os dados se acumulam para as Entregas 2 e 3
(exceções e incidentes).

- `data/gates.jsonl`: uma linha por gate por run (PR, release, imagem e o G9 do deploy).
- `data/deploys.jsonl`: uma linha por deploy com `status` `success`, `failure`, `rollback` ou `inconsistent`.

Escrito por [`scripts/learning-append.js`](../scripts/learning-append.js); a lógica pura fica em
[`scripts/lib/learning.js`](../scripts/lib/learning.js) e
[`scripts/lib/signature.js`](../scripts/lib/signature.js), ambas testadas.

## Campos

| Campo | Descrição |
|---|---|
| `schema_version` | `"1.2"` (1.1 adicionou `source_commit`, `deploy_commit`, `started_at`, `aborted_at`, `restored_at`; 1.2 adicionou o status `inconsistent` com `reported_status` e `inconsistency`, e `simulated`/`note`) |
| `kind` | `gate` ou `deploy` |
| `date` | ISO-8601 de quando a linha foi gerada |
| `repository`, `commit`, `pr`, `workflow`, `stage` | contexto do run (`commit` = o código; mantido por compatibilidade) |
| `source_commit` | o código: commit da `main` (ou do PR) que os gates avaliaram |
| `deploy_commit` | o commit de promoção em `env/sandbox` (o que o Argo CD aplicou). `null` quando o evento não foi promovido (PR, release bloqueado) |
| `run_id`, `run_attempt` | `run_attempt > 1` indica rerun (útil para detectar testes instáveis) |
| `gate` | `G1`…`G9`, `W1`…`W3` (deploy usa `G9`) |
| `blocking` | se o gate bloqueia |
| `status` | gate: `pass`/`fail`/`warn`/`error`; deploy: `success`/`failure`/`rollback`; G9 (gate ou deploy): `inconsistent` quando o status declarado diverge da medição (ver abaixo) |
| `reported_status`, `inconsistency` | só em `inconsistent`: o status que o job declarou e o motivo (`measured_value 0.5833 > limite 0.05 ...`) |
| `simulated`, `note` | `true` + motivo (ex.: `"qa-attack"`) em registros de teste que não são deploys reais; cópia de `policy/data/dora-simulated.json`, que é a fonte do DORA |
| `measured_value` | o `measured.value` do gate (deploy: taxa de erro máxima no canary) |
| `error_signature` | hash da mensagem normalizada (ver abaixo); `null` quando passou |
| `log_url` | link do log do job |
| `deployment_id`, `image` | só em `deploy` (`image` por digest) |
| `started_at` | só em `deploy`: quando a versão nova começou a receber tráfego (início do canary) |
| `aborted_at` | só em rollback: `status.abortedAt` do Rollout (a análise G9 reprovou) |
| `restored_at` | só em rollback: rollback concluído (estável com todas as réplicas prontas, canary zerado), lido do status do Rollout/ReplicaSets a cada 2 s. Tempo de restauração (DORA) = `restored_at - started_at` |

### Ligação entre as linhas do mesmo evento

Num release que chega ao cluster, todas as linhas têm o mesmo `source_commit` (o SHA da `main`) e o
mesmo `deploy_commit` (o commit assinado em `env/sandbox`):
- gates G1-G8 do release: gravadas pelo job `learning` do `release.yml` no fim do run, já com o
  `deploy_commit` do promote (`null` se o release foi bloqueado);
- G9 e a linha de `deploy`: gravadas pelo e2e, que lê `source_commit` do `promotion.json`.

```bash
git show origin/learning-data:data/gates.jsonl | jq -c 'select(.deploy_commit=="<sha env/sandbox>") | {gate,status,source_commit}'
```

## Status recalculado antes de gravar (`inconsistent`)

O incidente [50450203619](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50450203619)
(revalidação 3 do QA, G9 neutralizado por um `deploy/Kustomization`) gravou um deploy `success` com
`measured_value` 0.5833: 58% de erro registrado como sucesso. Agora o coletor
([`scripts/learning-append.js`](../scripts/learning-append.js), `reconcile` em
[`scripts/lib/learning.js`](../scripts/lib/learning.js)) recalcula, **antes de gravar**, o status de toda linha do
G9 a partir de `measured_value` e do limite (`max_error_rate` de `policy/data/g9.json`, hoje 0.05): se a linha diz
que passou (`success`, `pass` ou `warn`) e a medição passou do limite, grava `status: "inconsistent"`, com o status
declarado em `reported_status`. O DORA conta como **falha** todo deploy assim, a partir da medição do artefato do run,
não desta linha (ver [Fonte do DORA](#fonte-do-dora-este-branch-é-cache)). A direção contrária (falha com medição abaixo do limite)
não é inconsistente: o G9 também reprova por `/healthz` e por medição com erro.

## Fonte do DORA: este branch é cache

Qualquer um com escrita pode acrescentar um commit aqui, então o DORA não calcula nada a partir deste branch
(correções 13 a 15). Os deploys são as promoções assinadas de `env/sandbox`; a medição, o desfecho e os horários vêm dos passos do job deploy e do
artefato `gates-report-deploy` do run que cada uma cita, e os deploys de teste, de `policy/data/dora-simulated.json` na
`main`. O DORA compara as linhas `deploy` desses runs, e o `simulated` de todas, com essas fontes e **falha** se
diferirem, dizendo a entrada. As linhas de um `e2e-cluster` avulso (ex.: `incident`) ficam aqui como aprendizado e não contam. Detalhes em [gates.md](gates.md#fonte-do-dora-correções-13-a-15).

## Registros de teste (`simulated`)

Ataques do QA e simulações não são deploys reais. Para tirar um do DORA: PR na `main` com a entrada em
`policy/data/dora-simulated.json`, aprovado pelo dono, e depois do merge a mesma marca aqui, com
[`scripts/learning-mark.js`](../scripts/learning-mark.js) (idempotente; sem commit nem push: quem roda confere o diff e
publica). Entre o merge e a sincronização o DORA fica vermelho. Marcar só aqui também o deixa vermelho.

```bash
git worktree add /tmp/ld origin/learning-data
node scripts/learning-mark.js --dir /tmp/ld --note qa-attack --deployment-id 8682194374
git -C /tmp/ld diff --stat   # conferir; publicar só com o ok do dono
```

A marcação vale também para o backfill da Entrega 1.5 (rodar o mesmo comando sobre os dados reconstruídos).

## Assinatura do erro

`errorSignature(mensagem)` = primeiros 16 hex do sha256 da mensagem normalizada:
1. remove os prefixos de caminho do workspace e dos diretórios temporários (`/home/runner/work/<repo>/<repo>/`,
   `/tmp/…`, `/var/folders/…/T/…`, `%TEMP%` do Windows, `GITHUB_WORKSPACE`, cwd);
2. remove `arquivo:linha:coluna`, `line N, column M`, `(N:M)`;
3. troca timestamps, horários, durações, UUIDs, digests, SHAs e endereços por marcadores;
4. converte para minúsculas, colapsa espaços, remove linhas vazias e duplicadas e ordena as linhas.

IDs estáveis (regra do eslint ou do semgrep, `CVE-AAAA-NNNN`, nome do teste) são mantidos. Assim a mesma
causa gera a mesma assinatura em runs, máquinas e linhas diferentes, e causas diferentes geram
assinaturas diferentes. Testes: [`test/scripts/signature.test.js`](../test/scripts/signature.test.js).

## Concorrência

Vários jobs (PR, release, imagem, e2e) podem gravar ao mesmo tempo. O script usa um `git worktree`
temporário e, a cada tentativa: `fetch` do branch, `reset --hard` no topo remoto (equivale a fazer
rebase das nossas linhas sobre o que já foi publicado), append, commit e push. Se o push for recusado,
tenta de novo, até 6 vezes, com backoff exponencial e jitter. Como as linhas são reaplicadas sobre o
estado mais novo, nunca acontece conflito de merge no fim do arquivo.

## Como ler

```bash
git fetch origin learning-data
git show origin/learning-data:data/gates.jsonl | jq -c 'select(.status=="fail") | {gate, error_signature, pr, run_attempt}'
git show origin/learning-data:data/deploys.jsonl | jq -c '{date, status, measured_value, deployment_id, source_commit, deploy_commit, restored_at}'
```
