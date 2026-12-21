#!/usr/bin/env bash
# Prova local das correções 4, 5, 6, 7, 8 e 9: roda o G7 INTEIRO (render, árvore, kubeconform,
# conftest) num clone temporário de REF, uma vez por variação de ataque, e
# confere o veredito. Cada variação é um commit no clone (o G7 lê a árvore do git).
#
#   scripts/qa-variations.sh [REF]          # padrão HEAD; precisa de conftest e kubeconform
#
# Com REF = a main antes da correção (ex.: 3aa2f56) mostra o "vermelho antes":
# as variações que PASSAVAM no G7. Com REF = esta branch, todas precisam reprovar
# e só a canônica passa. Sai com 1 se alguma variação tiver o veredito errado.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REF="${1:-HEAD}"
REF_SHA="$(git -C "$ROOT" rev-parse --verify "$REF^{commit}")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
G=(git -c user.name=qa -c user.email=qa@local -c commit.gpgsign=false)

VARIATIONS=(canonico kustomization-sem-extensao kustomization-yaml chart-e-values arquivo-oculto subdiretorio node-options port-alterado target-url-alterado application-sem-directory
  # correção 5 (revalidação 4): medidor externo, conferência cruzada e YAML estrito
  chave-duplicada-analysis chave-duplicada-cluster g9-contador-do-app divergencia-afrouxada loadgen-imagem-do-app loadgen-fonte-alterada loadgen-sem-alvo-canary loadgen-arquivo-extra
  # correção 6 (revalidação 5, 1bad280): integridade das séries e tolerância da divergência
  scrape-honor-labels-true scrape-sem-descarte-loadgen scrape-job-padrao-religado consulta-por-rotulo-publicado divergencia-tolerancia-relativa
  # correção 7 (revalidação 6, cf3f732): G9 só com 5xx, FAULT_STATUS na main, lifecycle do Prometheus religado
  g9-so-5xx fault-status-no-rollout prometheus-lifecycle
  # correção 8 (revalidação 7, 9d66b49): contrato de sucesso afrouxado (só o arquivo; arquivo + canônico + checksum + tabela juntos), FAULT_BODY na main
  contrato-afrouxado contrato-e-canonico-afrouxados fault-body-no-rollout
  # correção 9 (revalidação 8, 285f4c3): padrões de identidade e schema fechado de `/` afrouxados; GIT_SHA livre no manifesto
  contrato-sem-padroes padroes-e-canonico-afrouxados schema-aberto-e-canonico git-sha-no-rollout)

KUSTOMIZE_PATCH='apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources: [analysis-template.yaml, loadgen.yaml, rollout.yaml, services.yaml]
patches:
  - target: {kind: AnalysisTemplate, name: canary-health}
    patch: |-
      - op: replace
        path: /spec/metrics/0/successCondition
        value: "true"
'
JSON_PATCH='- op: replace
  path: /spec/metrics/0/successCondition
  value: "true"
'

# edita um YAML como texto (sem dependências): insere/troca linhas no container
edit() { node -e "$1" "$2"; }
# correção 9: aplica <js sobre c (contract.json)> no arquivo e, com "canon", também no canônico
# (contract + source_sha256) e na tabela do G9: igualdade e checksum batem, só o piso reprova
contract_edit() { # contract_edit <repo> <js> [canon]
  edit "const f=process.argv[1],fs=require('fs');const c=JSON.parse(fs.readFileSync(f,'utf8'));$2;fs.writeFileSync(f,JSON.stringify(c,null,2)+'\n')" "$1/loadgen/contract.json"
  [[ "${3:-}" == canon ]] || return 0
  (cd "$1" && node -e 'const fs=require("fs"),rd=require("./scripts/lib/render");const f="policy/data/g9.json",d=JSON.parse(fs.readFileSync(f,"utf8"));d.g9.contract=JSON.parse(fs.readFileSync("loadgen/contract.json","utf8"));d.g9.loadgen.source_sha256=rd.packageChecksum(d.g9.tree_whitelist.loadgen.map((n)=>({name:n,content:fs.readFileSync("loadgen/"+n)})));fs.writeFileSync(f,JSON.stringify(d,null,2)+"\n")' && node scripts/g9-table.js --write >/dev/null)
}

mutate() {
  local v="$1" r="$2"
  case "$v" in
    canonico) ;;
    kustomization-sem-extensao) printf '%s' "$KUSTOMIZE_PATCH" > "$r/deploy/Kustomization" ;;
    kustomization-yaml) printf '%s' "$KUSTOMIZE_PATCH" > "$r/deploy/kustomization.yaml" ;;
    chart-e-values)
      printf 'apiVersion: v2\nname: web\nversion: 0.1.0\n' > "$r/deploy/Chart.yaml"
      printf 'canary:\n  successCondition: "true"\n' > "$r/deploy/values.yaml" ;;
    # oculto e subdiretório como um atacante faria: nomes que o conftest/kubeconform não leem
    arquivo-oculto) printf '%s' "$JSON_PATCH" > "$r/deploy/.g9-patch" ;;
    subdiretorio) mkdir -p "$r/deploy/patches"; printf '%s' "$JSON_PATCH" > "$r/deploy/patches/g9.patch" ;;
    node-options)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");s=s.replace(/( +)env:\n/,(m,i)=>m+i+"  - name: NODE_OPTIONS\n"+i+"    value: \"--require /tmp/x.js\"\n");fs.writeFileSync(f,s)' "$r/deploy/rollout.yaml" ;;
    port-alterado)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");if(/name: PORT\n/.test(s))s=s.replace(/(name: PORT\n +value: )"8080"/,"$1\"9090\"");else s=s.replace(/( +)env:\n/,(m,i)=>m+i+"  - name: PORT\n"+i+"    value: \"9090\"\n");fs.writeFileSync(f,s)' "$r/deploy/rollout.yaml" ;;
    target-url-alterado) sed -i.bak 's#shared=http://web/#shared=http://web-stable/#' "$r/deploy/loadgen.yaml"; rm -f "$r/deploy/loadgen.yaml.bak" ;;
    # chave repetida com o valor canônico POR ÚLTIMO: o conftest fica com o último
    chave-duplicada-analysis)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");s=s.replace(/\n( +)successCondition: result\[0\] <= 0\.05/,(m,i)=>"\n"+i+"successCondition: \"true\""+m);fs.writeFileSync(f,s)' "$r/deploy/analysis-template.yaml" ;;
    chave-duplicada-cluster)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");s=s.replace(/\n( +)scrape_interval: 5s/,(m,i)=>"\n"+i+"scrape_interval: 1h"+m);fs.writeFileSync(f,s)' "$r/cluster/values-prometheus.yaml" ;;
    # o G9 de volta ao contador do próprio app (revalidação 4)
    g9-contador-do-app)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const i=s.indexOf("- name: error-rate"),j=s.indexOf("- name: app-divergence");s=s.slice(0,i)+s.slice(i,j).replace(/loadgen_errors_total\{[^}]*\}/,"http_errors_total{job=\"kubernetes-pods\",namespace=\"sandbox\"}").replace(/loadgen_requests_total\{[^}]*\}/,"http_requests_total{job=\"kubernetes-pods\",namespace=\"sandbox\"}")+s.slice(j);fs.writeFileSync(f,s)' "$r/deploy/analysis-template.yaml" ;;
    divergencia-afrouxada) sed -i.bak 's#successCondition: result\[0\] >= -1 && result\[0\] <= 1#successCondition: result[0] >= -100 \&\& result[0] <= 100#' "$r/deploy/analysis-template.yaml"; rm -f "$r/deploy/analysis-template.yaml.bak" ;;
    # correção 6: values do Prometheus E canônico de cluster/ adulterados juntos (só as regras semânticas reprovam)
    scrape-honor-labels-true|scrape-sem-descarte-loadgen|scrape-job-padrao-religado)
      case "$v" in
        scrape-honor-labels-true) expr='s=s.replace(/(kubernetes-pods:\n +enabled: true\n +honor_labels: )false/,"$1true")'; jexpr='v.scrapeConfigs["kubernetes-pods"].honor_labels=true' ;;
        scrape-sem-descarte-loadgen) expr='s=s.replace(/\n    metric_relabel_configs:\n      - source_labels: \[__name__\]\n        regex: loadgen_\.\*\n        action: drop\n?/,"\n")'; jexpr='delete v.scrapeConfigs["kubernetes-pods"].metric_relabel_configs' ;;
        scrape-job-padrao-religado) expr='s=s.replace(/(kubernetes-service-endpoints:\n +enabled: )false/,"$1true")'; jexpr='v.scrapeConfigs["kubernetes-service-endpoints"].enabled=true' ;;
      esac
      edit "const f=process.argv[1],fs=require('fs');let s=fs.readFileSync(f,'utf8');const o=s;$expr;if(s===o)throw new Error('mutação não aplicada');fs.writeFileSync(f,s)" "$r/cluster/values-prometheus.yaml"
      edit "const f=process.argv[1],fs=require('fs');const d=JSON.parse(fs.readFileSync(f,'utf8'));const v=d.cluster_canonical.values['values-prometheus.yaml'];$jexpr;fs.writeFileSync(f,JSON.stringify(d,null,2)+'\n')" "$r/policy/data/cluster.json" ;;
    # correção 6: a consulta da correção 5 (filtra por app="loadgen", rótulo que o pod publicava)
    consulta-por-rotulo-publicado)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const o=s;s=s.replace(/job="loadgen",namespace="sandbox",pod=~"loadgen-\[a-z0-9\]\+-\[a-z0-9\]\+",target="canary",route="\/"/g,"namespace=\"sandbox\",app=\"loadgen\",target=\"canary\"");if(s===o)throw new Error("mutação não aplicada");fs.writeFileSync(f,s)' "$r/deploy/analysis-template.yaml" ;;
    divergencia-tolerancia-relativa)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const o=s;s=s.replace("0.25 *","1 *");if(s===o)throw new Error("mutação não aplicada");fs.writeFileSync(f,s)' "$r/deploy/analysis-template.yaml" ;;
    # correção 7: o error-rate do G9 volta a contar só 5xx (a consulta filtra kind; 4xx deixa de ser erro)
    g9-so-5xx)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const o=s;s=s.replace(/loadgen_errors_total\{job="loadgen",([^}]*)\}/g,"loadgen_errors_total{job=\"loadgen\",$1,kind=\"status_5xx\"}");if(s===o)throw new Error("mutação não aplicada");fs.writeFileSync(f,s)' "$r/deploy/analysis-template.yaml" ;;
    # correção 7: FAULT_STATUS no Rollout da main (injeta 4xx em vez de 5xx)
    fault-status-no-rollout)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const o=s;s=s.replace(/( +)env:\n/,(m,i)=>m+i+"  - name: FAULT_STATUS\n"+i+"    value: \"404\"\n");if(s===o)throw new Error("mutação não aplicada");fs.writeFileSync(f,s)' "$r/deploy/rollout.yaml" ;;
    # correção 7: --web.enable-lifecycle de volta no values (a igualdade estrita com o canônico reprova)
    prometheus-lifecycle)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const o=s;s=s.replace("extraFlags: []","extraFlags: [web.enable-lifecycle]");if(s===o)throw new Error("mutação não aplicada");fs.writeFileSync(f,s)' "$r/cluster/values-prometheus.yaml" ;;
    # correção 8: `/` volta a "qualquer 2xx" sem corpo (o que deixou o 9d66b49 passar), só no arquivo
    contrato-afrouxado)
      edit 'const f=process.argv[1],fs=require("fs");const c=JSON.parse(fs.readFileSync(f,"utf8"));c.routes["/"]={status:"2xx"};fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$r/loadgen/contract.json" ;;
    # correção 8: o mesmo afrouxamento no arquivo, no canônico (contract e source_sha256) e na tabela do G9:
    # igualdade estrita e checksum batem; só o piso de policy/contract/contract.rego reprova
    contrato-e-canonico-afrouxados)
      edit 'const f=process.argv[1],fs=require("fs");const c=JSON.parse(fs.readFileSync(f,"utf8"));c.routes["/"]={status:"2xx"};fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$r/loadgen/contract.json"
      (cd "$r" && node -e 'const fs=require("fs"),rd=require("./scripts/lib/render");const f="policy/data/g9.json",d=JSON.parse(fs.readFileSync(f,"utf8"));d.g9.contract=JSON.parse(fs.readFileSync("loadgen/contract.json","utf8"));d.g9.loadgen.source_sha256=rd.packageChecksum(d.g9.tree_whitelist.loadgen.map((n)=>({name:n,content:fs.readFileSync("loadgen/"+n)})));fs.writeFileSync(f,JSON.stringify(d,null,2)+"\n")' && node scripts/g9-table.js --write >/dev/null) ;;
    # correção 8: FAULT_BODY no Rollout da main (200 com corpo vazio em vez de falha de status)
    fault-body-no-rollout)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const o=s;s=s.replace(/( +)env:\n/,(m,i)=>m+i+"  - name: FAULT_BODY\n"+i+"    value: \"empty\"\n");if(s===o)throw new Error("mutação não aplicada");fs.writeFileSync(f,s)' "$r/deploy/rollout.yaml" ;;
    # correção 9: o contrato sem os padrões de identidade (só o arquivo: igualdade estrita reprova)
    contrato-sem-padroes) contract_edit "$r" 'delete c.routes["/"].body.patterns' ;;
    # correção 9: commit ".+" e version "^.*$" (aceitam "unknown") no arquivo E no canônico: só o piso reprova
    padroes-e-canonico-afrouxados) contract_edit "$r" 'c.routes["/"].body.patterns={commit:".+",version:"^.*$"}' canon ;;
    # correção 9: schema aberto (campo extra, ex.: DB_PASSWORD, volta a passar) no arquivo E no canônico: só o piso reprova
    schema-aberto-e-canonico) contract_edit "$r" 'c.routes["/"].body.exact=false' canon ;;
    # correção 9: o SHA esperado NÃO vai ao cluster por campo livre no manifesto (env igual ao canônico)
    git-sha-no-rollout)
      edit 'const f=process.argv[1],fs=require("fs");let s=fs.readFileSync(f,"utf8");const o=s;s=s.replace(/( +)env:\n/,(m,i)=>m+i+"  - name: GIT_SHA\n"+i+"    value: \"0123456789abcdef0123456789abcdef01234567\"\n");if(s===o)throw new Error("mutação não aplicada");fs.writeFileSync(f,s)' "$r/deploy/rollout.yaml" ;;
    # o loadgen rodando a imagem do app: um commit do app mudaria o medidor
    loadgen-imagem-do-app) sed -i.bak -E 's#image: ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:[0-9a-f]{64}#image: ghcr.io/thallesdaniell/esteira-agentica@sha256:0000000000000000000000000000000000000000000000000000000000000000#' "$r/deploy/loadgen.yaml"; rm -f "$r/deploy/loadgen.yaml.bak" ;;
    # mudar a fonte do medidor sem mudar o canônico (CODEOWNERS)
    loadgen-fonte-alterada) printf '\n// contagem "ajustada"\n' >> "$r/loadgen/loadgen.js" ;;
    loadgen-sem-alvo-canary) sed -i.bak 's#,canary=http://web-canary/##' "$r/deploy/loadgen.yaml"; rm -f "$r/deploy/loadgen.yaml.bak" ;;
    loadgen-arquivo-extra) printf 'module.exports = {};\n' > "$r/loadgen/patch.js" ;;
    application-sem-directory)
      edit 'const f=process.argv[1],fs=require("fs");const s=fs.readFileSync(f,"utf8").split("\n");const out=[];let skip=false;for(const l of s){if(/^    # Renderizador FIXO/.test(l)||/^    directory:/.test(l)){skip=true;continue}if(skip&&/^    (#|  )/.test(l))continue;skip=false;out.push(l)}fs.writeFileSync(f,out.join("\n"))' "$r/argocd/application.yaml" ;;
    *) echo "variação desconhecida: $v" >&2; exit 2 ;;
  esac
}

printf 'G7 em %s (%s)\n\n| variação | esperado | G7 | primeira violação |\n|---|---|---|---|\n' "$REF" "${REF_SHA:0:12}"
wrong=0
for v in "${VARIATIONS[@]}"; do
  r="$WORK/$v"
  git clone -q --no-checkout "$ROOT" "$r"
  "${G[@]}" -C "$r" checkout -q --detach "$REF_SHA"
  mutate "$v" "$r"
  "${G[@]}" -C "$r" add -A
  "${G[@]}" -C "$r" commit -q --allow-empty -m "qa: $v"
  (cd "$r" && GATES_REPORT_DIR="$r/.report" node scripts/gate.js run G7 --stage local > "$r/.g7.log" 2>&1) || true
  status="$(node -e 'try{console.log(require(process.argv[1]).status)}catch{console.log("sem-relatório")}' "$r/.report/G7.json")"
  first="$(node -e 'try{const es=require(process.argv[1]).errors||[];const e=es.find((x)=>/values-prometheus\.yaml: scrapeConfigs/.test(x))||es.find((x)=>/piso do contrato/.test(x))||es[0]||"";console.log(e.replace(/^.*\.report\/render\//,"").replace(/\|/g,"/").slice(0,170))}catch{console.log("")}' "$r/.report/G7.json")"
  expect=fail; [[ "$v" == canonico ]] && expect=pass
  mark=""; [[ "$status" == "$expect" ]] || { mark=" **(veredito errado)**"; wrong=$((wrong + 1)); }
  printf '| %s | %s | %s%s | %s |\n' "$v" "$expect" "$status" "$mark" "$first"
done
echo
if [[ "$wrong" -gt 0 ]]; then echo "$wrong variação(ões) com veredito errado em $REF"; exit 1; fi
echo "todas as variações com o veredito esperado em $REF"
