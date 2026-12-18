# Dados de aprendizado (branch `learning-data`) — CONGELADO

> **Desde a Entrega 1.5 este branch não recebe mais linhas.** Gates, deploys, canary e rollbacks são
> gravados na base de eventos única ([events.md](events.md)); o histórico abaixo foi importado por
> `scripts/backfill-events.js` com ids determinísticos. `scripts/learning-append.js` mantém a mesma
> interface, mas grava só na base. Este documento fica como referência do formato antigo e da regra
> da assinatura do erro (que os eventos continuam usando).

Cada resultado de gate e cada desfecho de deploy vira **uma linha JSON**, append-only, no branch
órfão `learning-data`. Não há IA nesta entrega. Os dados se acumulam para as Entregas 2 e 3
(exceções e incidentes).

- `data/gates.jsonl`: uma linha por gate por run (PR, release, imagem e o G9 do deploy).
- `data/deploys.jsonl`: uma linha por deploy com `status` `success`, `failure` ou `rollback`.

Escrito por [`scripts/learning-append.js`](../scripts/learning-append.js); a lógica pura fica em
[`scripts/lib/learning.js`](../scripts/lib/learning.js) e
[`scripts/lib/signature.js`](../scripts/lib/signature.js), ambas testadas.

## Campos

| Campo | Descrição |
|---|---|
| `schema_version` | `"1.1"` (1.1 adicionou `source_commit`, `deploy_commit`, `started_at`, `aborted_at`, `restored_at`) |
| `kind` | `gate` ou `deploy` |
| `date` | ISO-8601 de quando a linha foi gerada |
| `repository`, `commit`, `pr`, `workflow`, `stage` | contexto do run (`commit` = o código; mantido por compatibilidade) |
| `source_commit` | o código: commit da `main` (ou do PR) que os gates avaliaram |
| `deploy_commit` | o commit de promoção em `env/sandbox` (o que o Argo CD aplicou). `null` quando o evento não foi promovido (PR, release bloqueado) |
| `run_id`, `run_attempt` | `run_attempt > 1` indica rerun (útil para detectar testes instáveis) |
| `gate` | `G1`…`G9`, `W1`…`W3` (deploy usa `G9`) |
| `blocking` | se o gate bloqueia |
| `status` | gate: `pass`/`fail`/`warn`/`error`; deploy: `success`/`failure`/`rollback` |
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
