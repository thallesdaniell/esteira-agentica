# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-27T05:13:49.592Z. Janela: últimos 30 dias.
> Fonte: promoções assinadas pela chave do release em `env/sandbox` (uma por deploy) e o artefato do run que cada
> uma cita. A API de Deployments não entra na conta: só exibição. Não edite à mão.

| Métrica | Valor | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 7/dia · 49/semana | elite | deploys com sucesso ÷ dias observados (1 dia(s): do primeiro deploy até agora, mín. 1, máx. 30) |
| Lead time para mudanças | 0.48 h (mediana de 7) | elite | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 0% | elite | (failure + rollback) ÷ total de deploys |
| Tempo de restauração (DORA) | sem dados (mediana de 0) | sem dados | início do deploy com falha → rollback concluído (`restored_at`, registrado pelo Argo Rollouts) |
| Tempo até a correção | sem dados (mediana de 0) | não classificado | início do deploy com falha → próximo deploy success |

Deploys na janela: 7 (success 7, failure 0, dos quais rollback 0 e inconsistentes 0).


Commits de `env/sandbox` fora do cálculo, sem assinatura da chave atual do release: 29 (assinada pela chave revogada 5FD637A1ABDCB542), 8 (assinada pela chave revogada 8DEEEB6F97019A48).
Promoções sem desfecho medido, fora do cálculo: `7082d39` (run 52059092701: o run terminou em failure sem medir o deploy).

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

| Início | Fim | Promoção | Commit | Desfecho | Restaurado em |
|---|---|---|---|---|---|
| 2026-12-27T04:21:41.000Z | 2026-12-27T04:24:15.246Z | `71d5164` | `fff761c` | success |  |
| 2026-12-27T03:36:45Z | 2026-12-27T03:39:15.301Z | `77a6927` | `0369d3f` | success |  |
| 2026-12-27T03:03:53Z | 2026-12-27T03:06:23.579Z | `a0aa40e` | `95a5571` | success |  |
| 2026-12-27T02:28:26Z | 2026-12-27T02:30:57.837Z | `1d09945` | `2b72b74` | success |  |
| 2026-12-27T00:52:01Z | 2026-12-27T00:54:32.091Z | `004a6a9` | `289ef6f` | success |  |
| 2026-12-27T00:30:41Z | 2026-12-27T00:33:12.092Z | `8240c75` | `e48c834` | success |  |
| 2026-12-26T23:51:07.000Z | 2026-12-26T23:53:35Z | `f43e870` | `77a445d` | success |  |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| dora | 34 | 34 | 0.7 min |
| e2e-cluster | 60 | 52 | 3.2 min |
| loadgen-image | 15 | 10 | 0.5 min |
| perimeter-guard | 27 | 18 | 0.2 min |
| pr | 64 | 44 | 0.9 min |
| release | 61 | 46 | 13.2 min |
