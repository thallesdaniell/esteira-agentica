# Política G7 sobre cluster/ (values dos charts do sandbox), por IGUALDADE
# ESTRITA com policy/data/cluster.json. Roda com o conjunto dos arquivos:
#   conftest test cluster/ --combine --namespace cluster --policy policy/ --data policy/data
# Os values decidem o que o G9 mede: Service e porta do Prometheus (o address
# do AnalysisTemplate), intervalo e descoberta do scrape (anotações dos pods),
# o controller do Argo Rollouts e a verificação GPG do Argo CD. A revalidação 2
# do QA (PR #15) mostrou que mudar só o lado do cluster já basta para o G9
# medir nada. Arquivo a mais, a menos ou com qualquer campo diferente reprova.
# scripts/check-argocd.sh roda esta política antes de instalar (bootstrap.sh,
# e2e.sh, g10.sh).
package cluster

import data.main.diff_msgs

default canon := {}

canon := data.cluster_canonical.values

motivo := "motivo: os values do Prometheus, do Argo Rollouts e do Argo CD mudam o que o G9 mede e o que o Argo CD aceita; só a configuração canônica é instalada (PR #15)"

fonte := "fonte: policy/data/cluster.json"

base(p) := parts[count(parts) - 1] if parts := split(p, "/")

files := {base(f.path): f.contents | some f in input}

deny contains msg if {
	count(canon) == 0
	msg := "dados canônicos de cluster/ ausentes (data.cluster_canonical.values); rode conftest com --data policy/data e mantenha policy/data/cluster.json"
}

deny contains msg if {
	count(canon) > 0
	some name, _ in files
	not canon[name]
	msg := sprintf("cluster/%s: arquivo fora da lista branca; cluster/ só pode ter %v (%s; %s)", [name, sort([k | some k, _ in canon]), motivo, fonte])
}

deny contains msg if {
	some name, _ in canon
	not files[name]
	msg := sprintf("cluster/%s: ausente; o canônico exige o arquivo (%s; %s)", [name, motivo, fonte])
}

deny contains msg if {
	some name, want in canon
	got := files[name]
	some m in diff_msgs(sprintf("cluster/%s", [name]), got, want, sprintf("%s; %s", [motivo, fonte]))
	msg := m
}

# ---------------------------------------------------------------------------
# Integridade das séries de evidência do G9 (correção 6, revalidação 5, 1bad280).
# Regras SEMÂNTICAS sobre o scrape do Prometheus, além da igualdade estrita: com
# honor_labels: true o pod do app publicou loadgen_requests_total{app="loadgen",
# target="canary"} e diluiu o G9. Valem mesmo se canônico e values mudarem juntos.
#  - todo job ligado: honor_labels: false e honor_timestamps: false EXPLÍCITOS (o
#    chart mescla o mapa scrapeConfigs com os padrões, que têm honor_labels: true);
#  - todo job padrão do chart presente no mapa (ligado com as regras acima, ou
#    enabled: false): ausente = o padrão do chart volta;
#  - job "loadgen" ligado, só no namespace sandbox, mantendo só pods com
#    app=loadgen (rótulos da DESCOBERTA);
#  - todo outro job ligado descarta loadgen_* em metric_relabel_configs;
#  - nada de scrape fora do mapa (extraScrapeConfigs, scrapeConfigFiles,
#    serverFiles."prometheus.yml".scrape_configs).
# ---------------------------------------------------------------------------

prom_name := "values-prometheus.yaml"

motivo_scrape := "motivo: rótulos e séries publicados pelo pod não podem forjar a evidência do G9 (revalidação 5, 1bad280: o app publicou séries do loadgen com honor_labels: true e o G9 mediu 0,33% num canary com 60% de 500)"

# jobs padrão do chart prometheus 31.3.1 (PROMETHEUS_CHART_VERSION em scripts/bootstrap.sh)
chart_default_jobs := {
	"prometheus", "kubernetes-api-servers", "kubernetes-nodes", "kubernetes-nodes-cadvisor",
	"kubernetes-service-endpoints", "kubernetes-service-endpoints-slow", "prometheus-pushgateway",
	"kubernetes-services", "kubernetes-pods", "kubernetes-pods-slow",
}

loadgen_job := "loadgen"

loadgen_selector := {"action": "keep", "regex": "sandbox;loadgen", "source_labels": ["__meta_kubernetes_namespace", "__meta_kubernetes_pod_label_app"]}

loadgen_drop := {"action": "drop", "regex": "loadgen_.*", "source_labels": ["__name__"]}

prom_values := files[prom_name]

scrape_jobs := object.get(prom_values, "scrapeConfigs", {})

job_enabled(job) if not is_object(job)

job_enabled(job) if {
	is_object(job)
	object.get(job, "enabled", true) != false
}

has_rule(rules, want) if {
	some r in rules
	object.filter(r, {"action", "regex", "source_labels"}) == want
	count(object.keys(r)) == 3
}

deny contains msg if {
	some name, job in scrape_jobs
	job_enabled(job)
	not object.get(job, "honor_labels", true) == false
	msg := sprintf("cluster/%s: scrapeConfigs.%s: honor_labels = %v; precisa ser false explícito (rótulo publicado pelo pod vira exported_<nome> e nunca sobrescreve job, namespace, pod ou os rótulos da descoberta) (%s)", [prom_name, name, object.get(job, "honor_labels", "<ausente: o chart usa true>"), motivo_scrape])
}

deny contains msg if {
	some name, job in scrape_jobs
	job_enabled(job)
	not object.get(job, "honor_timestamps", true) == false
	msg := sprintf("cluster/%s: scrapeConfigs.%s: honor_timestamps = %v; precisa ser false explícito (o pod não escolhe o horário da amostra) (%s)", [prom_name, name, object.get(job, "honor_timestamps", "<ausente: padrão true>"), motivo_scrape])
}

deny contains msg if {
	prom_values
	some name in chart_default_jobs
	not name in object.keys(scrape_jobs)
	msg := sprintf("cluster/%s: scrapeConfigs.%s ausente; o chart mescla os jobs padrão (honor_labels: true) e ele voltaria: declare-o com enabled: false ou com honor_labels: false (%s)", [prom_name, name, motivo_scrape])
}

deny contains msg if {
	prom_values
	not job_enabled_named(loadgen_job)
	msg := sprintf("cluster/%s: scrapeConfigs.%s ausente ou desligado; o medidor externo do G9 precisa de um job próprio (%s)", [prom_name, loadgen_job, motivo_scrape])
}

job_enabled_named(name) if {
	job := scrape_jobs[name]
	is_object(job)
	job_enabled(job)
}

deny contains msg if {
	job_enabled_named(loadgen_job)
	job := scrape_jobs[loadgen_job]
	not has_rule(object.get(job, "relabel_configs", []), loadgen_selector)
	msg := sprintf("cluster/%s: scrapeConfigs.%s.relabel_configs sem o seletor por descoberta %v (só pods com app=loadgen no namespace sandbox) (%s)", [prom_name, loadgen_job, loadgen_selector, motivo_scrape])
}

deny contains msg if {
	job_enabled_named(loadgen_job)
	job := scrape_jobs[loadgen_job]
	sds := object.get(job, "kubernetes_sd_configs", [])
	not loadgen_sd_ok(sds)
	msg := sprintf("cluster/%s: scrapeConfigs.%s.kubernetes_sd_configs = %v; precisa ser [{role: pod, namespaces: {names: [sandbox]}}] (%s)", [prom_name, loadgen_job, sds, motivo_scrape])
}

loadgen_sd_ok(sds) if {
	count(sds) == 1
	sds[0].role == "pod"
	sds[0].namespaces.names == ["sandbox"]
}

deny contains msg if {
	some name, job in scrape_jobs
	name != loadgen_job
	job_enabled(job)
	not has_rule(object.get(job, "metric_relabel_configs", []), loadgen_drop)
	msg := sprintf("cluster/%s: scrapeConfigs.%s.metric_relabel_configs sem %v; série loadgen_* vinda de pod que não é o loadgen precisa ser descartada (%s)", [prom_name, name, loadgen_drop, motivo_scrape])
}

deny contains msg if {
	some k in ["extraScrapeConfigs", "scrapeConfigFiles"]
	v := object.get(prom_values, k, "")
	not v in {"", [], null}
	msg := sprintf("cluster/%s: %s preenchido; scrape só pelo mapa scrapeConfigs (onde valem as regras de integridade) (%s)", [prom_name, k, motivo_scrape])
}

deny contains msg if {
	sf := object.get(prom_values, "serverFiles", {})
	pyml := object.get(sf, "prometheus.yml", {})
	is_object(pyml)
	"scrape_configs" in object.keys(pyml)
	msg := sprintf("cluster/%s: serverFiles.\"prometheus.yml\".scrape_configs preenchido; scrape só pelo mapa scrapeConfigs (%s)", [prom_name, motivo_scrape])
}
