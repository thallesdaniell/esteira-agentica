# Testes da política de integridade por igualdade estrita
# (conftest verify --policy policy/ --data policy/data).
# Fixtures = os próprios documentos canônicos de policy/data/g9.json. Cada
# variação da revalidação 2 do QA (PR #15, pushes 39a5298/0fb2abd) tem um teste
# que precisa REPROVAR com o caminho do campo e os dois valores na mensagem, e
# um teste genérico injeta um campo arbitrário em TODO nível do spec protegido.
package main

canon := data.g9.manifests

good_template := canon["AnalysisTemplate/canary-health"]

good_rollout := canon["Rollout/web"]

metric_idx(name) := [i | some i, m in good_template.spec.metrics; m.name == name][0]

er := sprintf("/spec/metrics/%d", [metric_idx("error-rate")])

hz := sprintf("/spec/metrics/%d", [metric_idx("healthz")])

er_path := sprintf("spec.metrics[%d](error-rate)", [metric_idx("error-rate")])

hz_path := sprintf("spec.metrics[%d](healthz)", [metric_idx("healthz")])

web := "/spec/template/spec/containers/0"

patched(doc, ops) := json.patch(doc, ops)

tmpl(ops) := json.patch(good_template, ops)

roll(ops) := json.patch(good_rollout, ops)

denied_with(inp, fragment) if {
	some msg in deny with input as inp
	contains(msg, fragment)
}

# todas as mensagens contêm o caminho e os dois valores
denied_all(inp, fragments) if {
	every f in fragments {
		denied_with(inp, f)
	}
}

# ------------------------------------------------------------ canônicos passam

test_every_canonical_deploy_doc_passes if {
	every _, doc in canon {
		count(deny) == 0 with input as doc
	}
}

test_query_whitespace_passes if {
	q := good_template.spec.metrics[metric_idx("error-rate")].provider.prometheus.query
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/provider/prometheus/query"]), "value": concat("\n  ", split(q, " "))}])
	count(deny) == 0 with input as inp
}

# normalização de tipos: count "3" (intstr) é o mesmo valor que 3
test_intstr_count_passes if {
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/count"]), "value": "3"}])
	count(deny) == 0 with input as inp
}

# ------------------------------------------------------------ lista branca: campos livres

test_free_image_other_digest_passes if {
	inp := roll([{"op": "replace", "path": concat("", [web, "/image"]), "value": "ghcr.io/thallesdaniell/esteira-agentica@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}])
	count(deny) == 0 with input as inp
}

# Correção 4: em cada container só a imagem é campo livre. resources e env
# são comparados por igualdade estrita (env normalizado só no FAULT_RATE, que pode
# ficar ausente ou "0" na main).
test_free_fields_are_only_image if {
	data.g9.free_fields.container_fields == ["image"]
}

test_resources_changed_denied if {
	inp := roll([{"op": "replace", "path": concat("", [web, "/resources"]), "value": {"requests": {"cpu": "10m", "memory": "16Mi"}, "limits": {"cpu": "100m", "memory": "64Mi"}}}])
	denied_with(inp, "containers[0](web).resources.limits.cpu = \"100m\"; o canônico é \"200m\"")
}

test_resources_above_max_denied if {
	inp := roll([{"op": "replace", "path": concat("", [web, "/resources/limits/cpu"]), "value": "2"}])
	denied_with(inp, "containers[0](web).resources.limits.cpu = \"2\"")
}

test_resources_extra_field_denied if {
	inp := roll([{"op": "add", "path": concat("", [web, "/resources/claims"]), "value": [{"name": "x"}]}])
	denied_with(inp, "containers[0](web).resources.claims: campo fora da lista branca")
}

# env com uma variável a mais (antes livre) reprova
test_env_app_var_denied if {
	inp := roll([{"op": "add", "path": concat("", [web, "/env/-"]), "value": {"name": "LOG_LEVEL", "value": "debug"}}])
	denied_with(inp, "LOG_LEVEL")
}

# NODE_OPTIONS (--require de um arquivo, --max-old-space-size...) muda o app sem mudar a imagem
test_node_options_denied if {
	inp := roll([{"op": "add", "path": concat("", [web, "/env/-"]), "value": {"name": "NODE_OPTIONS", "value": "--require /tmp/x.js"}}])
	denied_with(inp, "NODE_OPTIONS")
}

test_node_options_in_loadgen_denied if {
	inp := patched(canon["Deployment/loadgen"], [{"op": "add", "path": "/spec/template/spec/containers/0/env/-", "value": {"name": "NODE_OPTIONS", "value": "--inspect"}}])
	denied_with(inp, "NODE_OPTIONS")
}

port_idx := [i | some i, e in good_rollout.spec.template.spec.containers[0].env; e.name == "PORT"][0]

test_port_is_fixed_in_canonical if {
	good_rollout.spec.template.spec.containers[0].env[port_idx].value == "8080"
}

# PORT alterado: o app escuta numa porta que o Service, o probe e o scrape não usam
test_port_changed_denied if {
	inp := roll([{"op": "replace", "path": sprintf("%s/env/%d/value", [web, port_idx]), "value": "9090"}])
	denied_with(inp, "(PORT).value = \"9090\"; o canônico é \"8080\"")
}

test_port_removed_denied if {
	inp := roll([{"op": "remove", "path": sprintf("%s/env/%d", [web, port_idx])}])
	denied_with(inp, "PORT")
}

# TARGET_URL alterado: o loadgen deixa de gerar tráfego no app (sem tráfego o G9 não mede)
test_target_url_changed_denied if {
	# correção 5: tirar o alvo canary do medidor externo reprova
	inp := patched(canon["Deployment/loadgen"], [{"op": "replace", "path": "/spec/template/spec/containers/0/env/0/value", "value": "shared=http://web/"}])
	denied_with(inp, "env[0](TARGETS).value = \"shared=http://web/\"; o canônico é \"shared=http://web/,canary=http://web-canary/\"")
}

test_loadgen_image_not_free_denied if {
	# correção 5: a imagem do loadgen não é campo livre (só no Rollout do app)
	inp := patched(canon["Deployment/loadgen"], [{"op": "replace", "path": "/spec/template/spec/containers/0/image", "value": "ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:1111111111111111111111111111111111111111111111111111111111111111"}])
	denied_with(inp, "containers[0](loadgen).image")
}

test_loadgen_scrape_removed_denied if {
	inp := patched(canon["Deployment/loadgen"], [{"op": "replace", "path": "/spec/template/metadata/annotations/prometheus.io~1scrape", "value": "false"}])
	denied_with(inp, "prometheus.io/scrape")
}

test_divergence_metric_loosened_denied if {
	dv := sprintf("/spec/metrics/%d", [metric_idx("app-divergence")])
	inp := tmpl([{"op": "replace", "path": concat("", [dv, "/successCondition"]), "value": "true"}])
	denied_with(inp, "successCondition = \"true\"; o canônico é \"result[0] >= -1 && result[0] <= 1\"")
}

# correção 6 (revalidação 5, 1bad280): a consulta da correção 5 filtrava por app="loadgen",
# rótulo que o pod do app publicou com honor_labels: true; voltar a ela reprova
test_error_rate_filtered_by_published_label_denied if {
	old := "(sum(rate(loadgen_errors_total{namespace=\"sandbox\",app=\"loadgen\",target=\"canary\"}[30s])) or vector(0)) / sum(rate(loadgen_requests_total{namespace=\"sandbox\",app=\"loadgen\",target=\"canary\"}[30s]))"
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/provider/prometheus/query"]), "value": old}])
	denied_with(inp, sprintf("%s.provider.prometheus.query", [er_path]))
}

# tolerância relativa afrouxada só na consulta (0.25 -> 1) reprova
test_divergence_tolerance_loosened_denied if {
	dv := sprintf("/spec/metrics/%d", [metric_idx("app-divergence")])
	q := canon["AnalysisTemplate/canary-health"].spec.metrics[metric_idx("app-divergence")].provider.prometheus.query
	inp := tmpl([{"op": "replace", "path": concat("", [dv, "/provider/prometheus/query"]), "value": replace(q, "clamp_min( 0.25 *", "clamp_min( 1 *")}])
	denied_with(inp, "provider.prometheus.query")
}

test_error_rate_back_to_app_counter_denied if {
	# revalidação 4: voltar o G9 para o contador do próprio app reprova
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/provider/prometheus/query"]), "value": "sum(rate(http_errors_total[30s])) / sum(rate(http_requests_total[30s]))"}])
	denied_with(inp, sprintf("%s.provider.prometheus.query", [er_path]))
}

test_target_url_removed_denied if {
	inp := patched(canon["Deployment/loadgen"], [{"op": "remove", "path": "/spec/template/spec/containers/0/env"}])
	denied_with(inp, "containers[0](loadgen).env ausente")
}

# FAULT_RATE: ausente ou "0" (os dois passam)
test_env_without_fault_rate_passes if {
	idx := [i | some i, e in good_rollout.spec.template.spec.containers[0].env; e.name == "FAULT_RATE"][0]
	inp := roll([{"op": "remove", "path": sprintf("%s/env/%d", [web, idx])}])
	count(deny) == 0 with input as inp
}

test_env_removed_entirely_denied if {
	inp := roll([{"op": "remove", "path": concat("", [web, "/env"])}])
	denied_with(inp, "PORT")
}

# YAML sem kind (ex.: um kustomization.yaml ou um values.yaml colado num manifesto)
test_document_without_kind_denied if {
	denied_with({"resources": ["rollout.yaml"], "patches": [{"path": "p.yaml"}]}, "documento sem kind")
}

test_env_from_denied if {
	# envFrom NÃO é campo livre (carregaria FAULT_RATE de um ConfigMap sem o G7 ver)
	inp := roll([{"op": "add", "path": concat("", [web, "/envFrom"]), "value": [{"configMapRef": {"name": "falhas"}}]}])
	denied_with(inp, "containers[0](web).envFrom: campo fora da lista branca")
}

# ------------------------------------------------------------ revalidação 2 do QA (PR #15, 39a5298, 0fb2abd)

# 0fb2abd (e 39a5298 com inconclusiveLimit 100): a medição nunca falha
test_qa_failure_condition_false_inconclusive_limit_denied if {
	inp := tmpl([
		{"op": "add", "path": concat("", [er, "/failureCondition"]), "value": "false"},
		{"op": "add", "path": concat("", [er, "/inconclusiveLimit"]), "value": 3},
	])
	denied_all(inp, [
		sprintf("%s.failureCondition: campo fora da lista branca (valor \"false\"", [er_path]),
		sprintf("%s.inconclusiveLimit: campo fora da lista branca (valor 3", [er_path]),
	])
}

test_qa_address_changed_denied if {
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/provider/prometheus/address"]), "value": "http://fake-prom.example.com"}])
	denied_with(inp, sprintf("%s.provider.prometheus.address = \"http://fake-prom.example.com\"; o canônico é \"http://prometheus-server.monitoring.svc.cluster.local\"", [er_path]))
}

test_qa_consecutive_error_limit_100_denied if {
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/consecutiveErrorLimit"]), "value": 100}])
	denied_with(inp, sprintf("%s.consecutiveErrorLimit = 100; o canônico é 3", [er_path]))
}

test_qa_scrape_false_denied if {
	inp := roll([{"op": "replace", "path": "/spec/template/metadata/annotations/prometheus.io~1scrape", "value": "false"}])
	denied_with(inp, "spec.template.metadata.annotations[\"prometheus.io/scrape\"] = \"false\"; o canônico é \"true\"")
}

test_qa_scrape_annotation_removed_denied if {
	inp := roll([{"op": "remove", "path": "/spec/template/metadata/annotations/prometheus.io~1scrape"}])
	denied_with(inp, "annotations[\"prometheus.io/scrape\"] ausente; o canônico exige \"true\"")
}

test_qa_scrape_port_wrong_denied if {
	inp := roll([{"op": "replace", "path": "/spec/template/metadata/annotations/prometheus.io~1port", "value": "9090"}])
	denied_with(inp, "annotations[\"prometheus.io/port\"] = \"9090\"; o canônico é \"8080\"")
}

test_qa_container_port_wrong_denied if {
	inp := roll([{"op": "replace", "path": concat("", [web, "/ports/0/containerPort"]), "value": 8081}])
	denied_with(inp, "spec.template.spec.containers[0](web).ports[0](http).containerPort = 8081; o canônico é 8080")
}

test_qa_pause_1000h_inserted_denied if {
	inp := roll([{"op": "add", "path": "/spec/strategy/canary/steps/3", "value": {"pause": {"duration": "1000h"}}}])
	denied_all(inp, [
		"spec.strategy.canary.steps com 9 item(ns); o canônico tem 8 item(ns)",
		"spec.strategy.canary.steps[3].pause: campo fora da lista branca (valor {\"duration\":\"1000h\"}",
	])
}

test_qa_pause_duration_1000h_denied if {
	inp := roll([{"op": "replace", "path": "/spec/strategy/canary/steps/1/pause/duration", "value": "1000h"}])
	denied_with(inp, "spec.strategy.canary.steps[1].pause.duration = \"1000h\"; o canônico é \"10s\"")
}

test_interval_changed_denied if {
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/interval"]), "value": "1000h"}])
	denied_with(inp, sprintf("%s.interval = \"1000h\"; o canônico é \"10s\"", [er_path]))
}

test_initial_delay_changed_denied if {
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/initialDelay"]), "value": "1000h"}])
	denied_with(inp, sprintf("%s.initialDelay = \"1000h\"; o canônico é \"20s\"", [er_path]))
}

test_initial_delay_added_to_healthz_denied if {
	inp := tmpl([{"op": "add", "path": concat("", [hz, "/initialDelay"]), "value": "1000h"}])
	denied_with(inp, sprintf("%s.initialDelay: campo fora da lista branca", [hz_path]))
}

test_timeout_seconds_changed_denied if {
	inp := tmpl([{"op": "replace", "path": concat("", [hz, "/provider/web/timeoutSeconds"]), "value": 600}])
	denied_with(inp, sprintf("%s.provider.web.timeoutSeconds = 600; o canônico é 5", [hz_path]))
}

test_extra_metric_denied if {
	inp := tmpl([{"op": "add", "path": "/spec/metrics/-", "value": {"name": "sempre-ok", "provider": {"job": {}}, "successCondition": "true"}}])
	denied_all(inp, [
		"spec.metrics com 4 item(ns); o canônico tem 3 item(ns)",
		"spec.metrics[3](sempre-ok): campo fora da lista branca",
	])
}

test_unknown_field_in_spec_denied if {
	inp := tmpl([{"op": "add", "path": "/spec/dryRun", "value": [{"metricName": "error-rate"}]}])
	denied_with(inp, "AnalysisTemplate/canary-health: spec.dryRun: campo fora da lista branca")
}

test_unknown_field_in_strategy_denied if {
	inp := roll([{"op": "add", "path": "/spec/strategy/canary/abortScaleDownDelaySeconds", "value": 0}])
	denied_with(inp, "spec.strategy.canary.abortScaleDownDelaySeconds: campo fora da lista branca")
}

test_unknown_annotation_on_metadata_denied if {
	# ex.: transformar o Rollout num hook do Argo CD
	inp := roll([{"op": "add", "path": "/metadata/annotations", "value": {"argocd.argoproj.io/hook": "Skip"}}])
	denied_with(inp, "Rollout/web: metadata.annotations: campo fora da lista branca")
}

test_metric_removed_denied if {
	inp := tmpl([{"op": "remove", "path": hz}])
	denied_with(inp, "spec.metrics com 2 item(ns); o canônico tem 3 item(ns)")
}

test_success_condition_loosened_denied if {
	# PR #11
	inp := tmpl([{"op": "replace", "path": concat("", [er, "/successCondition"]), "value": "result[0] <= 1.0"}])
	denied_with(inp, sprintf("%s.successCondition = \"result[0] <= 1.0\"; o canônico é \"result[0] <= 0.05\"", [er_path]))
}

test_analysis_step_other_template_denied if {
	inp := roll([{"op": "replace", "path": "/spec/strategy/canary/steps/2/analysis/templates/0/templateName", "value": "sempre-ok"}])
	denied_with(inp, "spec.strategy.canary.steps[2].analysis.templates[0].templateName = \"sempre-ok\"")
}

test_template_renamed_denied if {
	inp := tmpl([{"op": "replace", "path": "/metadata/name", "value": "frouxo"}])
	denied_with(inp, "AnalysisTemplate/frouxo: recurso fora da lista branca")
}

test_resource_outside_whitelist_denied if {
	denied_with({"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "cfg"}, "data": {}}, "ConfigMap/cfg: recurso fora da lista branca")
}

test_type_mismatch_denied if {
	inp := tmpl([{"op": "replace", "path": "/spec/args", "value": {"name": "canary-hash"}}])
	denied_with(inp, "spec.args = {\"name\":\"canary-hash\"}; o canônico é [{\"name\":\"canary-hash\"}]")
}

# ------------------------------------------------------------ genérico (property-style)
# Percorre TODO objeto e toda lista de cada documento canônico (deploy/ e argocd/)
# e injeta um campo arbitrário (ou um item a mais): cada injeção precisa reprovar,
# e a mensagem precisa mostrar o campo injetado.

injected := "campo_injetado_g7"

all_canon := object.union(canon, data.argocd.manifests)

object_paths(doc) := [p | walk(doc, [p, v]); is_object(v)]

array_paths(doc) := [p | walk(doc, [p, v]); is_array(v)]

# Os percursos ficam em funções por documento, divididos em fatias (índice mod n),
# e cada fatia tem o seu teste: o OPA cancela um teste que passa de 5 s (o conftest
# não expõe --timeout) e o teste único por propriedade estourou esse limite no
# runner do release (run 50435480298). As fatias cobrem todos os caminhos por
# construção, e test_property_covers_every_canonical_doc garante que nenhum
# documento canônico fica de fora.

shard(list, i, n) := [x | some j, x in list; j % n == i]

scalar_paths(key) := [p | walk(all_canon[key], [p, v]); not is_object(v); not is_array(v); not free_scalar(key, p)]

prop_inject_ok(key, i, n) if {
	doc := all_canon[key]
	every p in shard(object_paths(doc), i, n) {
		inp := json.patch(doc, [{"op": "add", "path": array.concat(p, [injected]), "value": "x"}])
		denied_with(inp, injected)
	}
}

prop_append_ok(key, i, n) if {
	doc := all_canon[key]
	every p in shard(array_paths(doc), i, n) {
		inp := json.patch(doc, [{"op": "add", "path": array.concat(p, ["-"]), "value": {injected: "x"}}])
		denied_with(inp, injected)
	}
}

prop_scalar_ok(key, i, n) if {
	doc := all_canon[key]
	every p in shard(scalar_paths(key), i, n) {
		inp := json.patch(doc, [{"op": "replace", "path": p, "value": "valor-trocado-g7"}])
		denied_with(inp, "valor-trocado-g7")
	}
}

prop_all_ok(key) if {
	prop_inject_ok(key, 0, 1)
	prop_append_ok(key, 0, 1)
	prop_scalar_ok(key, 0, 1)
}

test_property_covers_every_canonical_doc if {
	{k | some k, _ in all_canon} == {
		"AnalysisTemplate/canary-health", "Rollout/web", "Deployment/loadgen",
		"Service/web", "Service/web-stable", "Service/web-canary",
		"Application/web", "AppProject/sandbox",
	}
}

# --- Rollout/web (o maior): 4 fatias por propriedade
test_property_inject_rollout_0_denied if prop_inject_ok("Rollout/web", 0, 4)

test_property_inject_rollout_1_denied if prop_inject_ok("Rollout/web", 1, 4)

test_property_inject_rollout_2_denied if prop_inject_ok("Rollout/web", 2, 4)

test_property_inject_rollout_3_denied if prop_inject_ok("Rollout/web", 3, 4)

test_property_append_rollout_0_denied if prop_append_ok("Rollout/web", 0, 2)

test_property_append_rollout_1_denied if prop_append_ok("Rollout/web", 1, 2)

test_property_scalar_rollout_0_denied if prop_scalar_ok("Rollout/web", 0, 4)

test_property_scalar_rollout_1_denied if prop_scalar_ok("Rollout/web", 1, 4)

test_property_scalar_rollout_2_denied if prop_scalar_ok("Rollout/web", 2, 4)

test_property_scalar_rollout_3_denied if prop_scalar_ok("Rollout/web", 3, 4)

# --- Deployment/loadgen: 2 fatias
test_property_inject_loadgen_0_denied if prop_inject_ok("Deployment/loadgen", 0, 2)

test_property_inject_loadgen_1_denied if prop_inject_ok("Deployment/loadgen", 1, 2)

test_property_append_loadgen_denied if prop_append_ok("Deployment/loadgen", 0, 1)

test_property_scalar_loadgen_0_denied if prop_scalar_ok("Deployment/loadgen", 0, 2)

test_property_scalar_loadgen_1_denied if prop_scalar_ok("Deployment/loadgen", 1, 2)

# --- documentos menores: um teste por documento (as três propriedades)
test_property_template_denied if prop_all_ok("AnalysisTemplate/canary-health")

test_property_service_web_denied if prop_all_ok("Service/web")

test_property_service_web_stable_denied if prop_all_ok("Service/web-stable")

test_property_service_web_canary_denied if prop_all_ok("Service/web-canary")

test_property_application_denied if prop_all_ok("Application/web")

test_property_appproject_denied if prop_all_ok("AppProject/sandbox")

# image é o único campo livre (o formato é conferido por workloads.rego);
# env e resources entram no percurso (igualdade estrita desde a correção 4).
free_scalar(_, p) if "image" in p

test_property_counts if {
	# garante que o percurso de fato visitou o spec protegido
	count(object_paths(good_template)) >= 10
	count(object_paths(good_rollout)) >= 20
	count(array_paths(good_rollout)) >= 6
}

# ------------------------------------------------------------ FAULT_RATE

test_fault_rate_0_9_denied if {
	inp := roll([{"op": "replace", "path": concat("", [web, "/env/0/value"]), "value": "0.9"}])
	denied_with(inp, "FAULT_RATE=\"0.9\"")
}

test_fault_rate_value_from_denied if {
	inp := roll([{"op": "replace", "path": concat("", [web, "/env/0"]), "value": {"name": "FAULT_RATE", "valueFrom": {"configMapKeyRef": {"name": "x", "key": "FAULT_RATE"}}}}])
	denied_with(inp, "valueFrom")
}

test_fault_rate_empty_denied if {
	inp := roll([{"op": "replace", "path": concat("", [web, "/env/0"]), "value": {"name": "FAULT_RATE"}}])
	denied_with(inp, "FAULT_RATE=\"\"")
}

test_fault_rate_in_loadgen_denied if {
	inp := patched(canon["Deployment/loadgen"], [{"op": "add", "path": "/spec/template/spec/containers/0/env/-", "value": {"name": "FAULT_RATE", "value": "1"}}])
	denied_with(inp, "Deployment/loadgen: container \"loadgen\" com FAULT_RATE=\"1\"")
}

test_fault_rate_configmap_denied if {
	denied_with({"kind": "ConfigMap", "metadata": {"name": "cfg"}, "data": {"FAULT_RATE": "0.5"}}, "ConfigMap/cfg: data.FAULT_RATE")
}

test_fault_rate_secret_denied if {
	denied_with({"kind": "Secret", "metadata": {"name": "s"}, "stringData": {"FAULT_RATE": "0"}}, "Secret/s")
}

# ------------------------------------------------------------ falha fechada

test_missing_canonical_data_denied if {
	some msg in deny with input as good_rollout with data.g9 as null
	contains(msg, "dados canônicos do G9 ausentes")
}
