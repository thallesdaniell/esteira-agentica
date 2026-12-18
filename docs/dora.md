# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-18T16:57:51.803Z. Janela: últimos 30 dias.
> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)
> e runs do GitHub Actions. Não edite à mão.

| Métrica | Valor | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 7/dia · 49/semana | elite | deploys com sucesso ÷ dias observados (1 dia(s): do primeiro deploy até agora, mín. 1, máx. 30) |
| Lead time para mudanças | 0.14 h (mediana de 5) | elite | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 36.4% | média | (failure + rollback) ÷ total de deploys |
| Tempo de restauração (DORA) | 0.7 min (mediana de 2) | elite | início do deploy com falha → rollback concluído (`restored_at`, registrado pelo Argo Rollouts) |
| Tempo até a correção | 52.8 min (mediana de 3) | não classificado | início do deploy com falha → próximo deploy success |

Deploys na janela: 11 (success 7, failure 4, dos quais rollback 4).
2 falha(s) sem `restored_at` (registradas antes da medição pelo Argo Rollouts, ou sem rollback confirmado) ficam fora do tempo de restauração.
**Incidente aberto** desde 2026-12-18T16:57:10Z (deployment 8669237446): falta um deploy success para fechar o tempo até a correção.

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
| dora | 3 | 3 | 0.4 min |
| e2e-cluster | 14 | 11 | 3.3 min |
| pr | 12 | 8 | 0.7 min |
| release | 11 | 7 | 4.8 min |
