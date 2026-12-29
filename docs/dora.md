# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-29T17:20:55.736Z. Janela: últimos 30 dias.
> Fonte: promoções assinadas pela chave do release em `env/sandbox` (uma por deploy), os passos do job deploy e o
> artefato do run que cada uma cita. A API de Deployments não entra na conta: só exibição. Não edite à mão.

**Amostra pequena (10 deploys em 2 dias)**: com menos de 14 dias observados ou menos de 10 deploys reais a classificação não é mostrada ([regra](#amostra-pequena)).

| Métrica | Valor (real) | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 3.664/dia · 25.65/semana | amostra pequena (10 deploys em 2 dias) | deploys reais com sucesso ÷ dias observados (2.73 dia(s): do primeiro deploy real até agora, mín. 1, máx. 30) |
| Lead time para mudanças | 0.46 h (mediana de 10) | amostra pequena (10 deploys em 2 dias) | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 0% | amostra pequena (10 deploys em 2 dias) | promoções com falha a partir da aplicação da imagem nova (passo do job deploy, canary abortado ou rollback), em qualquer tentativa ÷ total de promoções com desfecho |
| Tempo de restauração (DORA) | sem dados (mediana de 0) | sem dados | início do deploy real com falha → rollback concluído (`restored_at`, registrado pelo Argo Rollouts) |
| Tempo até a correção | sem dados (mediana de 0) | não classificado | início do deploy real com falha → próximo deploy success |

Deploys reais na janela: 10 (success 10, failure 0, dos quais rollback 0 e inconsistentes 0).



Commits de `env/sandbox` fora do cálculo, sem assinatura da chave atual do release: 29 (assinada pela chave revogada 5FD637A1ABDCB542), 8 (assinada pela chave revogada 8DEEEB6F97019A48).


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

O `incident` do e2e (falha injetada, `FAULT_RATE`) não é promoção assinada e não entra na conta; os testes
do QA saem por `policy/data/dora-simulated.json`. Na base de eventos (docs/events.md) os dois são gravados com
`simulated: true` e ficam fora das quatro métricas. Provam que o rollback funciona; não são falha de mudança.

## Deploys

| Início | Fim | Promoção | Commit | Desfecho | Restaurado em |
|---|---|---|---|---|---|
| 2026-12-27T21:00:18.000Z | 2026-12-27T21:03:01.561Z | `2e66e89` | `4e35520` | success |  |
| 2026-12-27T05:55:58.000Z | 2026-12-27T05:58:32.127Z | `c14fa2a` | `202ccdd` | success |  |
| 2026-12-27T05:17:03.000Z | 2026-12-27T05:19:35.507Z | `7082d39` | `dbaa748` | success |  |
| 2026-12-27T04:21:41.000Z | 2026-12-27T04:24:15.246Z | `71d5164` | `fff761c` | success |  |
| 2026-12-27T03:36:45Z | 2026-12-27T03:39:15.301Z | `77a6927` | `0369d3f` | success |  |
| 2026-12-27T03:03:53Z | 2026-12-27T03:06:23.579Z | `a0aa40e` | `95a5571` | success |  |
| 2026-12-27T02:28:26Z | 2026-12-27T02:30:57.837Z | `1d09945` | `2b72b74` | success |  |
| 2026-12-27T00:52:01Z | 2026-12-27T00:54:32.091Z | `004a6a9` | `289ef6f` | success |  |
| 2026-12-27T00:30:41Z | 2026-12-27T00:33:12.092Z | `8240c75` | `e48c834` | success |  |
| 2026-12-26T23:51:07.000Z | 2026-12-26T23:53:35Z | `f43e870` | `77a445d` | success |  |

## Classificação das promoções

| Promoção | Run | Resultado | Por quê |
|---|---|---|---|
| `2e66e89` | 52169391020 | sucesso | tentativa 1, passo `E2E (aplica a imagem nova)`: verde |
| `c14fa2a` | 52064504881 | sucesso | tentativa 1, passo `E2E (aplica a imagem nova)`: verde |
| `7082d39` | 52059092701 | sucesso | tentativa 3, passo `E2E`: verde; tentativa(s) 2: infra, ver abaixo |
| `71d5164` | 52055046399 | sucesso | tentativa 1, passo `E2E`: verde |
| `77a6927` | 52048981579 | sucesso | tentativa 2, passo `E2E`: verde; tentativa(s) 1: infra, ver abaixo |
| `a0aa40e` | 52046966249 | sucesso | tentativa 1, passo `E2E`: verde |
| `1d09945` | 52043307213 | sucesso | tentativa 1, passo `E2E`: verde |
| `004a6a9` | 52032977412 | sucesso | tentativa 1, passo `E2E`: verde |
| `8240c75` | 52030613894 | sucesso | tentativa 1, passo `E2E`: verde |
| `f43e870` | 52026464874 | sucesso | tentativa 1, passo `E2E`: verde |

## Falhas de pipeline por infra (fora da taxa de falha)

Tentativas do job deploy que falharam **antes** de a imagem nova ser aplicada no cluster (`policy/data/dora-steps.json`): 2.

| Run | Tentativa | Promoção | Passo | Motivo |
|---|---|---|---|---|
| 52059092701 | 2 | `7082d39` | `E2E` | argocd-redis não ficou pronto em 10 min, no helm install do Argo CD (bootstrap.sh, antes de registrar a Application) |
| 52048981579 | 1 | `77a6927` | `E2E` | argocd-redis não ficou pronto em 10 min, no helm install do Argo CD (bootstrap.sh, antes de registrar a Application) |

## Deployments em failure fora da conta

GitHub Deployments em failure na janela sem falha correspondente numa promoção assinada: 22. Só exibição: não mudam nenhum número.

| Deployment | Environment | Commit | Run | Criado em | Motivo |
|---|---|---|---|---|---|
| 8875051754 | e2e | `fff761c` | 52059134368 | 2026-12-27T04:53:41Z | b03c9d760bfc não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8874863702 | sandbox | `fff761c` | 52057416352 | 2026-12-27T04:36:22Z | 16f861779430 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8874265036 | sandbox | `0369d3f` | 52052238847 | 2026-12-27T03:45:33Z | 0fc76b95300a não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8761564003 | sandbox | `cc00118` | 51085437697 | 2026-12-22T14:44:47Z | 6bb59033b44d não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8742059215 | sandbox | `e8c79bd` | 50923644153 | 2026-12-21T23:21:18Z | 2a31de109876 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8716344572 | sandbox | `14f2b9a` | 50718939615 | 2026-12-21T03:10:03Z | 4c0dd73aac75 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8714653247 | sandbox | `8a4d22c` | 50704221804 | 2026-12-21T01:09:31Z | promoção 6f586cb866ca assinada pela chave revogada 5FD637A1ABDCB542 |
| 8713550292 | sandbox | `edb0a6b` | 50696392242 | 2026-12-20T23:46:20Z | 783a5d33181b não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8713004020 | sandbox | `95093be` | 50692133791 | 2026-12-20T23:04:51Z | f4afa779a7bf não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8711795103 | sandbox | `94c3e25` | 50682602375 | 2026-12-20T21:33:23Z | 29eac533e792 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8702250629 | sandbox | `f673db5` | 50607439709 | 2026-12-20T09:28:42Z | 02bd493842ce não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8698259447 | sandbox | `f0f0db2` | 50575196157 | 2026-12-20T03:24:29Z | aeb3a397209a não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8697554838 | sandbox | `208f412` | 50569441601 | 2026-12-20T02:19:05Z | f206b48bae02 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8689468943 | sandbox | `8664fda` | 50505233477 | 2026-12-19T15:33:17Z | 995897366fce não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8688925369 | sandbox | `dddb1d6` | 50501294064 | 2026-12-19T14:54:15Z | 131607026ac2 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8688169159 | sandbox | `3225127` | 50495358467 | 2026-12-19T13:54:35Z | b66cbdebceef não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8682476777 | sandbox | `1163284` | 50452006074 | 2026-12-19T06:04:19Z | 5e72565c22df não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8676342865 | sandbox | `39a5298` | 50400649786 | 2026-12-18T22:26:06Z | promoção 993de995248a assinada pela chave revogada 8DEEEB6F97019A48; teste marcado qa-attack |
| 8669237446 | sandbox | `8f2d7ed` | 50343176526 | 2026-12-18T16:56:29Z | 88b858c1c3ee não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8660984322 | sandbox | `5afd4fa` | 50281090895 | 2026-12-18T11:01:23Z | 59fbc4f60935 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8659358494 | sandbox | `7da0beb` | 50268876275 | 2026-12-18T09:45:42Z | c742a2ee40a2 não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |
| 8651228361 | sandbox | `167fcb9` | 50203992290 | 2026-12-18T01:49:20Z | a90b601f8f2b não é promoção de env/sandbox; run do e2e-cluster.yml, sem promoção assinada |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| dora | 40 | 40 | 0.7 min |
| e2e-cluster | 64 | 55 | 3.1 min |
| events-deploy | 2 | 2 | 0.6 min |
| loadgen-image | 15 | 10 | 0.5 min |
| perimeter-guard | 33 | 23 | 0.2 min |
| pr | 69 | 47 | 0.9 min |
| release | 64 | 49 | 13.2 min |
