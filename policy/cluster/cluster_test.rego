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

# sem os jobs padrão, as anotações prometheus.io/scrape dos pods não são descobertas
test_prometheus_scrape_configs_replaced_denied if {
	v := json.patch(prom, [{"op": "add", "path": "/scrapeConfigFiles", "value": []}, {"op": "add", "path": "/serverFiles", "value": {"prometheus.yml": {"scrape_configs": []}}}])
	denied_with(replace_file("values-prometheus.yaml", v), "serverFiles: campo fora da lista branca")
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

# genérico: um campo injetado em qualquer nível de qualquer values reprova
test_property_inject_field_at_every_level_denied if {
	every name, v in data.cluster_canonical.values {
		every p in [p | walk(v, [p, x]); is_object(x)] {
			got := json.patch(v, [{"op": "add", "path": array.concat(p, ["campo_injetado_g7"]), "value": "x"}])
			denied_with(replace_file(name, got), "campo_injetado_g7")
		}
	}
}
