# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-18T10:29:53.241Z. Janela: últimos 30 dias.
> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)
> e runs do GitHub Actions. Não edite à mão.

| Métrica | Valor | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 4/dia · 28/semana | elite | deploys com sucesso ÷ dias observados (1 dia(s): do primeiro deploy até agora, mín. 1, máx. 30) |
| Lead time para mudanças | 0.14 h (mediana de 3) | elite | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 33.3% | média | (failure + rollback) ÷ total de deploys |
| Tempo de restauração (DORA) | sem dados (mediana de 0) | sem dados | início do deploy com falha → rollback concluído (`restored_at`, registrado pelo Argo Rollouts) |
| Tempo até a correção | 10.9 min (mediana de 1) | não classificado | início do deploy com falha → próximo deploy success |

Deploys na janela: 6 (success 4, failure 2, dos quais rollback 2).
2 falha(s) sem `restored_at` (registradas antes da medição pelo Argo Rollouts, ou sem rollback confirmado) ficam fora do tempo de restauração.
**Incidente aberto** desde 2026-12-18T09:46:27Z (deployment 8659358494): falta um deploy success para fechar o tempo até a correção.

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
| 2026-12-18T09:45:42Z | 2026-12-18T09:46:27Z | 8659358494 | `7da0beb` | failure (rollback) |  |
| 2026-12-18T09:40:10Z | 2026-12-18T09:42:44Z | 8659245410 | `7da0beb` | success |  |
| 2026-12-18T01:57:45Z | 2026-12-18T02:00:16Z | 8651361608 | `d296548` | success |  |
| 2026-12-18T01:49:20Z | 2026-12-18T01:50:01Z | 8651228361 | `167fcb9` | failure (rollback) |  |
| 2026-12-18T01:43:43Z | 2026-12-18T01:46:17Z | 8651136518 | `167fcb9` | success |  |
| 2026-12-18T01:33:54Z | 2026-12-18T01:33:55Z | 8650978435 | `578eb6f` | success |  |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| dora | 2 | 2 | 0.4 min |
| e2e-cluster | 5 | 5 | 2.5 min |
| pr | 7 | 4 | 0.7 min |
| release | 6 | 4 | 5.7 min |
