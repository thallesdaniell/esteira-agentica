# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-18T09:47:08.490Z. Janela: últimos 30 dias.
> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)
> e runs do GitHub Actions. Não edite à mão.

| Métrica | Valor | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 0.133/dia (0.93/semana) | médio | deploys com sucesso ÷ dias da janela |
| Lead time para mudanças | 0.14 h (mediana de 3) | elite | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 33.3% | médio | (failure + rollback) ÷ total de deploys |
| Tempo de recuperação | 10.3 min (mediana de 1) | elite | primeiro failure → próximo success |

Deploys na janela: 6 (success 4, failure 2, dos quais rollback 2).
**Incidente aberto** desde 2026-12-18T09:46:27Z (deployment 8659358494).

## Deploys

| Quando | Deployment | Commit | Desfecho |
|---|---|---|---|
| 2026-12-18T09:46:27Z | 8659358494 | `7da0beb` | failure (rollback) |
| 2026-12-18T09:42:44Z | 8659245410 | `7da0beb` | success |
| 2026-12-18T02:00:16Z | 8651361608 | `d296548` | success |
| 2026-12-18T01:50:01Z | 8651228361 | `167fcb9` | failure (rollback) |
| 2026-12-18T01:46:17Z | 8651136518 | `167fcb9` | success |
| 2026-12-18T01:33:55Z | 8650978435 | `578eb6f` | success |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| dora | 1 | 1 | 0.3 min |
| e2e-cluster | 5 | 5 | 2.5 min |
| pr | 7 | 4 | 0.7 min |
| release | 6 | 4 | 5.7 min |
