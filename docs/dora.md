# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-18T02:01:09.877Z. Janela: últimos 30 dias.
> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)
> e runs do GitHub Actions. Não edite à mão.

| Métrica | Valor | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 0.1/dia (0.7/semana) | médio | deploys com sucesso ÷ dias da janela |
| Lead time para mudanças | 0.14 h (mediana de 3) | elite | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 25% | alto | (failure + rollback) ÷ total de deploys |
| Tempo de recuperação | 10.3 min (mediana de 1) | elite | primeiro failure → próximo success |

Deploys na janela: 4 (success 3, failure 1, dos quais rollback 1).
Nenhum incidente aberto.

## Deploys

| Quando | Deployment | Commit | Desfecho |
|---|---|---|---|
| 2026-12-18T02:00:16Z | 8651361608 | `d296548` | success |
| 2026-12-18T01:50:01Z | 8651228361 | `167fcb9` | failure (rollback) |
| 2026-12-18T01:46:17Z | 8651136518 | `167fcb9` | success |
| 2026-12-18T01:33:55Z | 8650978435 | `578eb6f` | success |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| e2e-cluster | 3 | 3 | 2.4 min |
| pr | 6 | 4 | 0.7 min |
| release | 4 | 3 | 5.8 min |
