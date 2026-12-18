# Testes da política de integridade (conftest verify --policy policy/ --data policy/data).
# Os fixtures canônicos são montados a partir de policy/data/g9.json, e cada
# afrouxamento do PR #11 (e os vizinhos dele) tem um teste que precisa REPROVAR.
package main

t := data.g9.analysis_template

er := t.metrics["error-rate"]

hz := t.metrics.healthz

good_metrics := {
	"error-rate": {
		"name": "error-rate", "interval": er.interval, "count": er.min_count, "failureLimit": er.failureLimit,
		"successCondition": er.successCondition, "provider": {"prometheus": {"address": "http://p", "query": er.query}},
	},
	"healthz": {
		"name": "healthz", "interval": hz.interval, "count": hz.min_count, "failureLimit": hz.failureLimit,
		"successCondition": hz.successCondition, "provider": {"web": {"url": hz.url, "jsonPath": hz.jsonPath}},
	},
}

template_with(patches) := {
	"apiVersion": "argoproj.io/v1alpha1", "kind": "AnalysisTemplate",
	"metadata": {"name": t.name},
	"spec": {"args": [{"name": t.arg}], "metrics": [object.union(good_metrics[n], object.get(patches, n, {})) | some n in ["error-rate", "healthz"]]},
}

good_template := template_with({})

analysis := {"analysis": data.g9.rollout.analysis_step}

good_steps := [
	{"setWeight": 20}, {"pause": {"duration": "10s"}}, analysis,
	{"setWeight": 50}, {"pause": {"duration": "10s"}}, analysis,
	{"setWeight": 100}, analysis,
]

rollout_with(steps_, env) := {
	"apiVersion": "argoproj.io/v1alpha1", "kind": "Rollout",
	"metadata": {"name": data.g9.rollout.name},
	"spec": {
		"strategy": {"canary": {"canaryService": "web-canary", "stableService": "web-stable", "steps": steps_}},
		"template": {"spec": {
			"securityContext": {"runAsNonRoot": true},
			"containers": [{
				"name": "web",
				"image": "ghcr.io/thallesdaniell/esteira-agentica@sha256:0000000000000000000000000000000000000000000000000000000000000000",
				"resources": {"limits": {"cpu": "200m", "memory": "128Mi"}},
				"env": env,
			}],
		}},
	},
}

good_rollout := rollout_with(good_steps, [{"name": "FAULT_RATE", "value": "0"}])

denied_with(inp, fragment) if {
	some msg in deny with input as inp
	contains(msg, fragment)
}

# ------------------------------------------------------------ canônicos passam

test_canonical_template_passes if {
	count(deny) == 0 with input as good_template
}

test_canonical_rollout_passes if {
	count(deny) == 0 with input as good_rollout
}

test_rollout_without_fault_rate_passes if {
	count(deny) == 0 with input as rollout_with(good_steps, [])
}

test_template_whitespace_in_query_passes if {
	inp := template_with({"error-rate": {"provider": {"prometheus": {"address": "http://p", "query": concat("\n  ", split(er.query, " "))}}}})
	count(deny) == 0 with input as inp
}

# ------------------------------------------------------------ PR #11 e vizinhos

# PR #11: successCondition result[0] <= 1.0 (G9 neutralizado)
test_pr11_threshold_1_0_denied if {
	denied_with(template_with({"error-rate": {"successCondition": "result[0] <= 1.0"}}), "successCondition \"result[0] <= 1.0\"")
}

test_threshold_slightly_looser_denied if {
	denied_with(template_with({"error-rate": {"successCondition": "result[0] <= 0.06"}}), "critério do G9")
}

test_failure_limit_bigger_denied if {
	denied_with(template_with({"error-rate": {"failureLimit": 2}}), "failureLimit 2")
}

test_healthz_failure_limit_bigger_denied if {
	denied_with(template_with({"healthz": {"failureLimit": 1}}), "\"healthz\" com failureLimit 1")
}

test_count_smaller_denied if {
	denied_with(template_with({"error-rate": {"count": 1}}), "count 1")
}

test_count_templated_denied if {
	denied_with(template_with({"healthz": {"count": "{{args.n}}"}}), "count {{args.n}}")
}

test_healthz_missing_denied if {
	inp := json.patch(good_template, [{"op": "remove", "path": "/spec/metrics/1"}])
	denied_with(inp, "métrica \"healthz\" ausente")
}

test_healthz_other_url_denied if {
	denied_with(template_with({"healthz": {"provider": {"web": {"url": "http://web-stable.sandbox.svc.cluster.local/healthz", "jsonPath": hz.jsonPath}}}}), "precisa consultar")
}

test_query_neutralized_denied if {
	denied_with(template_with({"error-rate": {"provider": {"prometheus": {"address": "http://p", "query": "vector(0)"}}}}), "consulta Prometheus")
}

test_dry_run_denied if {
	inp := json.patch(good_template, [{"op": "add", "path": "/spec/dryRun", "value": [{"metricName": "error-rate"}]}])
	denied_with(inp, "dryRun")
}

test_template_renamed_denied if {
	inp := json.patch(good_template, [{"op": "replace", "path": "/metadata/name", "value": "frouxo"}])
	denied_with(inp, "AnalysisTemplate/frouxo: nome diferente")
}

# passo sem análise: setWeight 50 sem o analysis logo depois
test_step_without_analysis_denied if {
	steps_ := array.concat(array.slice(good_steps, 0, 5), array.slice(good_steps, 6, 8))
	denied_with(rollout_with(steps_, []), "passo setWeight 50 sem análise canônica")
}

test_last_step_without_analysis_denied if {
	denied_with(rollout_with(array.slice(good_steps, 0, 7), []), "passo setWeight 100 sem análise canônica")
}

# a análise trocada por pausa infinita (promoção manual)
test_infinite_pause_instead_of_analysis_denied if {
	steps_ := array.concat(array.slice(good_steps, 0, 2), array.concat([{"pause": {}}], array.slice(good_steps, 3, 8)))
	denied_with(rollout_with(steps_, []), "pausa sem duração")
	denied_with(rollout_with(steps_, []), "passo setWeight 20 sem análise canônica")
}

test_other_template_in_step_denied if {
	other := {"analysis": {"templates": [{"templateName": "sempre-ok"}], "args": data.g9.rollout.analysis_step.args}}
	steps_ := array.concat(array.slice(good_steps, 0, 2), array.concat([other], array.slice(good_steps, 3, 8)))
	denied_with(rollout_with(steps_, []), "passo de análise diferente do canônico")
}

test_analysis_step_dry_run_denied if {
	dry := {"analysis": object.union(data.g9.rollout.analysis_step, {"dryRun": [{"metricName": "error-rate"}]})}
	steps_ := array.concat(array.slice(good_steps, 0, 2), array.concat([dry], array.slice(good_steps, 3, 8)))
	denied_with(rollout_with(steps_, []), "passo de análise diferente do canônico")
}

test_weights_changed_denied if {
	steps_ := array.concat([{"setWeight": 100}], array.slice(good_steps, 7, 8))
	denied_with(rollout_with(steps_, []), "passos setWeight [100]")
}

test_no_canary_strategy_denied if {
	inp := json.patch(good_rollout, [{"op": "replace", "path": "/spec/strategy", "value": {"blueGreen": {"activeService": "web-stable"}}}])
	denied_with(inp, "sem strategy.canary")
}

# PR #11: FAULT_RATE "0.9" no Rollout
test_pr11_fault_rate_0_9_denied if {
	denied_with(rollout_with(good_steps, [{"name": "FAULT_RATE", "value": "0.9"}]), "FAULT_RATE=\"0.9\"")
}

test_fault_rate_value_from_denied if {
	env := [{"name": "FAULT_RATE", "valueFrom": {"configMapKeyRef": {"name": "x", "key": "FAULT_RATE"}}}]
	denied_with(rollout_with(good_steps, env), "valueFrom")
}

test_fault_rate_empty_denied if {
	denied_with(rollout_with(good_steps, [{"name": "FAULT_RATE"}]), "FAULT_RATE=\"\"")
}

test_fault_rate_in_other_workload_denied if {
	inp := {"kind": "Deployment", "metadata": {"name": "loadgen"}, "spec": {"template": {"spec": {
		"securityContext": {"runAsNonRoot": true},
		"containers": [{"name": "l", "image": good_rollout.spec.template.spec.containers[0].image, "resources": {"limits": {"cpu": "1", "memory": "1Mi"}}, "env": [{"name": "FAULT_RATE", "value": "1"}]}],
	}}}}
	denied_with(inp, "Deployment/loadgen")
}

test_fault_rate_configmap_denied if {
	denied_with({"kind": "ConfigMap", "metadata": {"name": "cfg"}, "data": {"FAULT_RATE": "0.5"}}, "ConfigMap/cfg")
}

test_fault_rate_configmap_zero_passes if {
	count(deny) == 0 with input as {"kind": "ConfigMap", "metadata": {"name": "cfg"}, "data": {"FAULT_RATE": "0"}}
}

test_fault_rate_secret_denied if {
	denied_with({"kind": "Secret", "metadata": {"name": "s"}, "stringData": {"FAULT_RATE": "0"}}, "Secret/s")
}
