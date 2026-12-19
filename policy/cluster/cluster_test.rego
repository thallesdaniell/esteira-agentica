# Testes da política de cluster/ (values dos charts) por igualdade estrita.
package cluster

canon_files := [{"path": sprintf("cluster/%s", [name]), "contents": v} | some name, v in data.cluster_canonical.values]

replace_file(name, v) := array.concat([f | some f in canon_files; f.path != sprintf("cluster/%s", [name])], [{"path": sprintf("cluster/%s", [name]), "contents": v}])

prom := data.cluster_canonical.values["values-prometheus.yaml"]

rollouts := data.cluster_canonical.values["values-rollouts.yaml"]

denied_with(inp, fragment) if {
	some msg in deny with input as inp
	contains(msg, fragment)
}

test_canonical_cluster_passes if {
	count(deny) == 0 with input as canon_files
}

test_cluster_canonical_has_the_three_charts if {
	object.keys(data.cluster_canonical.values) == {"values-argocd.yaml", "values-prometheus.yaml", "values-rollouts.yaml"}
}

# o address canônico do AnalysisTemplate é prometheus-server.monitoring: mudar o Service quebra o G9
test_prometheus_service_port_changed_denied if {
	v := json.patch(prom, [{"op": "add", "path": "/server/service", "value": {"servicePort": 9090}}])
	denied_with(replace_file("values-prometheus.yaml", v), "cluster/values-prometheus.yaml: server.service: campo fora da lista branca")
}

test_prometheus_scrape_interval_changed_denied if {
	v := json.patch(prom, [{"op": "replace", "path": "/server/global/scrape_interval", "value": "10m"}])
	denied_with(replace_file("values-prometheus.yaml", v), "server.global.scrape_interval = \"10m\"; o canônico é \"5s\"")
}

# scrape fora do mapa scrapeConfigs: reprova pela igualdade E pela regra de integridade
test_prometheus_scrape_configs_replaced_denied if {
	v := json.patch(prom, [{"op": "add", "path": "/scrapeConfigFiles", "value": []}, {"op": "add", "path": "/serverFiles", "value": {"prometheus.yml": {"scrape_configs": []}}}])
	denied_with(replace_file("values-prometheus.yaml", v), "serverFiles: campo fora da lista branca")
	denied_with(replace_file("values-prometheus.yaml", v), "serverFiles.\"prometheus.yml\".scrape_configs preenchido")
}

test_rollouts_controller_disabled_denied if {
	v := json.patch(rollouts, [{"op": "replace", "path": "/controller/replicas", "value": 0}])
	denied_with(replace_file("values-rollouts.yaml", v), "cluster/values-rollouts.yaml: controller.replicas = 0; o canônico é 1")
}

test_argocd_gpg_disabled_denied if {
	v := json.patch(data.cluster_canonical.values["values-argocd.yaml"], [{"op": "add", "path": "/configs/params/reposerver.enable.git.submodule", "value": true}])
	denied_with(replace_file("values-argocd.yaml", v), "cluster/values-argocd.yaml: configs.params[\"reposerver.enable.git.submodule\"]: campo fora da lista branca")
}

test_extra_file_denied if {
	denied_with(array.concat(canon_files, [{"path": "cluster/values-extra.yaml", "contents": {}}]), "cluster/values-extra.yaml: arquivo fora da lista branca")
}

test_missing_file_denied if {
	inp := [f | some f in canon_files; f.path != "cluster/values-prometheus.yaml"]
	denied_with(inp, "cluster/values-prometheus.yaml: ausente")
}

test_missing_data_denied if {
	some msg in deny with input as canon_files with data.cluster_canonical as null
	contains(msg, "dados canônicos de cluster/ ausentes")
}

# genérico: um campo injetado em qualquer nível de qualquer values reprova.
# Em fatias (índice mod n), um teste por fatia: desde a correção 6 o values do
# Prometheus tem o scrape inteiro (~40 objetos) e o teste único passava de 1 s
# local; o OPA cancela um teste que passa de 5 s (runner do Actions é mais lento).
cluster_object_paths(name) := [p | walk(data.cluster_canonical.values[name], [p, x]); is_object(x)]

cluster_shard(list, i, n) := [x | some j, x in list; j % n == i]

cluster_inject_ok(name, i, n) if {
	v := data.cluster_canonical.values[name]
	every p in cluster_shard(cluster_object_paths(name), i, n) {
		got := json.patch(v, [{"op": "add", "path": array.concat(p, ["campo_injetado_g7"]), "value": "x"}])
		denied_with(replace_file(name, got), "campo_injetado_g7")
	}
}

test_property_inject_field_argocd_denied if cluster_inject_ok("values-argocd.yaml", 0, 1)

test_property_inject_field_rollouts_denied if cluster_inject_ok("values-rollouts.yaml", 0, 1)

test_property_inject_field_prometheus_0_denied if cluster_inject_ok("values-prometheus.yaml", 0, 4)

test_property_inject_field_prometheus_1_denied if cluster_inject_ok("values-prometheus.yaml", 1, 4)

test_property_inject_field_prometheus_2_denied if cluster_inject_ok("values-prometheus.yaml", 2, 4)

test_property_inject_field_prometheus_3_denied if cluster_inject_ok("values-prometheus.yaml", 3, 4)

# as fatias cobrem todos os values canônicos
test_property_covers_every_cluster_values if {
	object.keys(data.cluster_canonical.values) == {"values-argocd.yaml", "values-rollouts.yaml", "values-prometheus.yaml"}
}

# ---------------------------------------------------------------------------
# Correção 6 (revalidação 5, 1bad280): integridade do scrape. Cada teste confere a
# regra SEMÂNTICA (mensagem própria), que vale mesmo com o canônico mudado junto:
# o "with data.cluster_canonical.values as" simula o canônico adulterado igual.
# ---------------------------------------------------------------------------

prom_patched(ops) := json.patch(prom, ops)

# canônico e values adulterados JUNTOS: só as regras semânticas podem reprovar
denied_even_with_canon(v, fragment) if {
	canon2 := json.patch(data.cluster_canonical.values, [{"op": "replace", "path": "/values-prometheus.yaml", "value": v}])
	some msg in deny with input as replace_file("values-prometheus.yaml", v) with data.cluster_canonical.values as canon2
	contains(msg, fragment)
}

test_canonical_scrape_is_explicit if {
	prom.scrapeConfigs.loadgen.honor_labels == false
	prom.scrapeConfigs["kubernetes-pods"].honor_labels == false
}

test_honor_labels_true_on_app_job_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/kubernetes-pods/honor_labels", "value": true}])
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-pods: honor_labels = true; precisa ser false")
}

test_honor_labels_true_on_loadgen_job_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/loadgen/honor_labels", "value": true}])
	denied_even_with_canon(v, "scrapeConfigs.loadgen: honor_labels = true")
}

# ausente = o chart mescla o padrão (honor_labels: true)
test_honor_labels_missing_denied if {
	v := prom_patched([{"op": "remove", "path": "/scrapeConfigs/kubernetes-pods/honor_labels"}])
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-pods: honor_labels = <ausente: o chart usa true>")
}

test_honor_timestamps_true_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/kubernetes-pods/honor_timestamps", "value": true}])
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-pods: honor_timestamps = true")
}

# religar um job padrão do chart sem as regras (ex.: service-endpoints com honor_labels: true)
test_chart_default_job_enabled_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/kubernetes-service-endpoints", "value": {"enabled": true}}])
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-service-endpoints: honor_labels = <ausente")
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-service-endpoints.metric_relabel_configs sem")
}

test_chart_default_job_missing_denied if {
	v := prom_patched([{"op": "remove", "path": "/scrapeConfigs/kubernetes-pods-slow"}])
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-pods-slow ausente; o chart mescla os jobs padrão")
}

test_app_job_without_loadgen_drop_denied if {
	v := prom_patched([{"op": "remove", "path": "/scrapeConfigs/kubernetes-pods/metric_relabel_configs"}])
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-pods.metric_relabel_configs sem")
}

# o drop "afrouxado" (outro regex) não conta
test_app_job_with_weaker_drop_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/kubernetes-pods/metric_relabel_configs/0/regex", "value": "loadgen_requests_total_x"}])
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-pods.metric_relabel_configs sem")
}

test_loadgen_job_missing_denied if {
	v := prom_patched([{"op": "remove", "path": "/scrapeConfigs/loadgen"}])
	denied_even_with_canon(v, "scrapeConfigs.loadgen ausente ou desligado")
}

test_loadgen_job_disabled_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/loadgen/enabled", "value": false}])
	denied_even_with_canon(v, "scrapeConfigs.loadgen ausente ou desligado")
}

# o job do loadgen selecionando pelo rótulo do pod do APP (ou sem seletor) reprova
test_loadgen_job_selector_changed_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/loadgen/relabel_configs/0/regex", "value": "sandbox;(loadgen|web)"}])
	denied_even_with_canon(v, "scrapeConfigs.loadgen.relabel_configs sem o seletor por descoberta")
}

test_loadgen_job_all_namespaces_denied if {
	v := prom_patched([{"op": "replace", "path": "/scrapeConfigs/loadgen/kubernetes_sd_configs", "value": [{"role": "pod"}]}])
	denied_even_with_canon(v, "scrapeConfigs.loadgen.kubernetes_sd_configs")
}

test_extra_scrape_configs_denied if {
	v := prom_patched([{"op": "add", "path": "/extraScrapeConfigs", "value": "- job_name: x\n  honor_labels: true\n"}])
	denied_even_with_canon(v, "extraScrapeConfigs preenchido")
}

test_scrape_config_files_denied if {
	v := prom_patched([{"op": "add", "path": "/scrapeConfigFiles", "value": ["/etc/x.yml"]}])
	denied_even_with_canon(v, "scrapeConfigFiles preenchido")
}

# a configuração da revalidação 5 (chart padrão: sem scrapeConfigs) reprova pelas regras
test_revalidacao5_default_chart_scrape_denied if {
	v := json.remove(prom, ["scrapeConfigs"])
	denied_even_with_canon(v, "scrapeConfigs.loadgen ausente ou desligado")
	denied_even_with_canon(v, "scrapeConfigs.kubernetes-pods ausente; o chart mescla")
}
