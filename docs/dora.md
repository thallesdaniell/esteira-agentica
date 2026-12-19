# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-19T12:06:13.894Z. Janela: últimos 30 dias.
> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)
> e runs do GitHub Actions. Não edite à mão.

| Métrica | Valor | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 10.423/dia · 72.96/semana | elite | deploys com sucesso ÷ dias observados (1.44 dia(s): do primeiro deploy até agora, mín. 1, máx. 30) |
| Lead time para mudanças | 0.21 h (mediana de 10) | elite | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 31.8% | média | (failure + rollback) ÷ total de deploys |
| Tempo de restauração (DORA) | 0.7 min (mediana de 4) | elite | início do deploy com falha → rollback concluído (`restored_at`, registrado pelo Argo Rollouts) |
| Tempo até a correção | 52.8 min (mediana de 7) | não classificado | início do deploy com falha → próximo deploy success |

Deploys na janela: 22 (success 15, failure 7, dos quais rollback 6 e inconsistentes 1).
Inconsistente = o registro do G9 diz que passou, mas a taxa de erro medida passou do limite (`status: inconsistent` no learning-data): conta como falha.
Fora do cálculo (registros de teste no learning-data, `simulated: true`): 8682259287 (`38c1e79`, simulated (qa-attack)), 8682194374 (`38c1e79`, simulated (qa-attack)).
3 falha(s) sem `restored_at` (registradas antes da medição pelo Argo Rollouts, ou sem rollback confirmado) ficam fora do tempo de restauração.
Nenhum incidente aberto.

## Classificação

Faixas usadas (State of DevOps / DORA). A classe de cada métrica acima sai desta tabela:

| Métrica | elite | alta | média | baixa |
|---|---|---|---|---|
| Frequência de deploy | >= 1/dia | >= 1/semana | >= 1/mês | < 1/mês |
| Lead time para mudanças | < 1 dia | < 1 semana | < 1 mês | >= 1 mês |
| Taxa de falha em mudanças | <= 15% | <= 30% | <= 45% | > 45% |
| Tempo de restauração (DORA) | < 1 h | < 1 dia | < 1 semana | >= 1 semana |

O tempo até a correção é mostrado à parte e não entra na classificação: inclui o tempo de
escrever, revisar e promover a correção, não só o de devolver o serviço à versão estável.

## Deploys

| Início | Fim | Deployment | Commit | Desfecho | Restaurado em |
|---|---|---|---|---|---|
| 2026-12-19T12:02:30Z | 2026-12-19T12:05:06Z | 8686649028 | `36929ae` | success |  |
| 2026-12-19T06:04:19Z | 2026-12-19T06:04:58Z | 8682476777 | `1163284` | failure (rollback) | 2026-12-19T06:04:58.000Z |
| 2026-12-19T05:58:35Z | 2026-12-19T06:01:05Z | 8682409062 | `1163284` | success |  |
| 2026-12-19T03:36:37Z | 2026-12-19T03:39:12Z | 8680777368 | `2eb3141` | success |  |
| 2026-12-19T03:23:49Z | 2026-12-19T03:23:50Z | 8680624279 | `b639c33` | success |  |
| 2026-12-18T22:46:04Z | 2026-12-18T22:48:44Z | 8676694951 | `bd1b821` | success |  |
| 2026-12-18T22:38:26Z | 2026-12-18T22:41:00Z | 8676562507 | `0fb2abd` | failure (inconsistente) |  |
| 2026-12-18T22:33:11Z | 2026-12-18T22:35:51Z | 8676470297 | `0fb2abd` | success |  |
| 2026-12-18T22:26:06Z | 2026-12-18T22:26:24Z | 8676342865 | `39a5298` | failure (rollback) | 2026-12-18T22:26:24.000Z |
| 2026-12-18T21:52:44Z | 2026-12-18T21:55:18Z | 8675685233 | `adce2c2` | success |  |
| 2026-12-18T18:48:29Z | 2026-12-18T18:51:03Z | 8671864458 | `f9ef9b6` | success |  |
| 2026-12-18T16:56:29Z | 2026-12-18T16:57:10Z | 8669237446 | `8f2d7ed` | failure (rollback) | 2026-12-18T16:57:10.000Z |
| 2026-12-18T16:46:58Z | 2026-12-18T16:49:37Z | 8669014904 | `8f2d7ed` | success |  |
| 2026-12-18T11:01:23Z | 2026-12-18T11:02:04Z | 8660984322 | `5afd4fa` | failure (rollback) | 2026-12-18T11:02:03.000Z |
| 2026-12-18T10:51:51Z | 2026-12-18T10:54:32Z | 8660790031 | `5afd4fa` | success |  |
| 2026-12-18T10:38:29Z | 2026-12-18T10:38:29Z | 8660497707 | `4cdbd8c` | success |  |
| 2026-12-18T09:45:42Z | 2026-12-18T09:46:27Z | 8659358494 | `7da0beb` | failure (rollback) |  |
| 2026-12-18T09:40:10Z | 2026-12-18T09:42:44Z | 8659245410 | `7da0beb` | success |  |
| 2026-12-18T01:57:45Z | 2026-12-18T02:00:16Z | 8651361608 | `d296548` | success |  |
| 2026-12-18T01:49:20Z | 2026-12-18T01:50:01Z | 8651228361 | `167fcb9` | failure (rollback) |  |
| 2026-12-18T01:43:43Z | 2026-12-18T01:46:17Z | 8651136518 | `167fcb9` | success |  |
| 2026-12-18T01:33:54Z | 2026-12-18T01:33:55Z | 8650978435 | `578eb6f` | success |  |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| dora | 6 | 6 | 0.4 min |
| e2e-cluster | 27 | 20 | 3.3 min |
| pr | 24 | 16 | 0.8 min |
| release | 22 | 16 | 7.3 min |
