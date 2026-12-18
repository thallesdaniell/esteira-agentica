# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-18T22:04:20.179Z. Janela: últimos 30 dias.
> Fonte: base de eventos (`deploy.started`/`deploy.rollback`/`deploy.finished`, docs/events.md; rollback = failure)
> e runs do GitHub Actions. Não edite à mão. Só deploys **reais** entram nas métricas; os simulados aparecem à parte.

**Amostra pequena (8 deploys em 1 dia)**: com menos de 14 dias observados ou menos de 10 deploys reais a classificação não é mostrada ([regra](#amostra-pequena)).

| Métrica | Valor (real) | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 8/dia · 56/semana | amostra pequena (8 deploys em 1 dia) | deploys reais com sucesso ÷ dias observados (1 dia(s): do primeiro deploy real até agora, mín. 1, máx. 30) |
| Lead time para mudanças | 0.14 h (mediana de 5) | amostra pequena (8 deploys em 1 dia) | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 0% | amostra pequena (8 deploys em 1 dia) | (failure + rollback) ÷ total de deploys reais |
| Tempo de restauração (DORA) | sem dados (mediana de 0) | sem dados | início do deploy real com falha → rollback concluído (`restored_at`, registrado pelo Argo Rollouts) |
| Tempo até a correção | sem dados (mediana de 0) | não classificado | início do deploy real com falha → próximo deploy success |

Deploys reais na janela: 8 (success 8, failure 0, dos quais rollback 0).
Simulados (falha injetada: cenário incident, FAULT_RATE; fora das métricas): 4 deploys, 4 rollbacks de teste; restauração mediana 0.7 min.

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

### Amostra pequena

Com menos de **14 dias observados** OU menos de **10 deploys reais** na janela, a classe
não é mostrada: no lugar dela vai "amostra pequena (N deploys em D dias)" (aqui, no dashboard e em
`/api/dora`). Os dois limites ficam numa constante só, `SMALL_SAMPLE` em
[`events/src/lib/dora.js`](../events/src/lib/dora.js), usada pelo Worker e por este gerador.

### Real e simulado

Deploys com falha injetada de propósito (cenário `incident` do e2e, deploy a partir de `incident/<run>`,
`FAULT_RATE` no commit de ambiente) são gravados com `simulated: true` (docs/events.md) e ficam fora
das quatro métricas e da classificação. Eles provam que o rollback funciona; não são falha de mudança.

## Deploys

| Início | Fim | Deployment | Commit | Desfecho | Restaurado em |
|---|---|---|---|---|---|
| 2026-12-18T18:48:29.000Z | 2026-12-18T18:51:04.890Z | gh-8671864458 | `f9ef9b6` | success |  |
| 2026-12-18T16:56:29.000Z | 2026-12-18T16:57:13.063Z | gh-8669237446 | `8f2d7ed` | failure (rollback) · simulado | 2026-12-18T16:57:10.000Z |
| 2026-12-18T16:46:58.000Z | 2026-12-18T16:49:39.147Z | gh-8669014904 | `8f2d7ed` | success |  |
| 2026-12-18T11:01:23.000Z | 2026-12-18T11:02:04.000Z | gh-8660984322 | `5afd4fa` | failure (rollback) · simulado | 2026-12-18T11:02:03.000Z |
| 2026-12-18T10:51:50.000Z | 2026-12-18T10:54:32.000Z | gh-8660790031 | `5afd4fa` | success |  |
| 2026-12-18T10:38:29.000Z | 2026-12-18T10:38:29.000Z | gh-8660497707 | `4cdbd8c` | success |  |
| 2026-12-18T09:45:42.000Z | 2026-12-18T09:46:27.000Z | gh-8659358494 | `7da0beb` | failure (rollback) · simulado |  |
| 2026-12-18T09:40:10.000Z | 2026-12-18T09:42:44.000Z | gh-8659245410 | `7da0beb` | success |  |
| 2026-12-18T01:57:45.000Z | 2026-12-18T02:00:16.000Z | gh-8651361608 | `d296548` | success |  |
| 2026-12-18T01:49:20.000Z | 2026-12-18T01:50:01.000Z | gh-8651228361 | `167fcb9` | failure (rollback) · simulado |  |
| 2026-12-18T01:43:43.000Z | 2026-12-18T01:46:17.000Z | gh-8651136518 | `167fcb9` | success |  |
| 2026-12-18T01:33:54.000Z | 2026-12-18T01:33:55.000Z | gh-8650978435 | `578eb6f` | success |  |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| dora | 2 | 2 | 0.4 min |
| e2e-cluster | 11 | 9 | 2.7 min |
| pr | 11 | 7 | 0.7 min |
| release | 9 | 6 | 4.8 min |
