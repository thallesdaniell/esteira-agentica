# Política G7: integridade da configuração de deploy (correção do PR #11).
#
# O PR #11 (QA) mostrou que G1-G8 passavam com o G9 neutralizado
# (successCondition 1.0), FAULT_RATE 0.9 no Rollout e AppProject sem
# signatureKeys. Esta política compara deploy/ com os valores canônicos de
# policy/data/g9.json (carregado com `conftest --data policy/data`): o mesmo
# arquivo gera a tabela do G9 em docs/gates.md (scripts/g9-table.js).
# Toda mensagem diz o que divergiu, o valor esperado e o MOTIVO da regra.
package main

g9 := data.g9

tmpl := g9.analysis_template

motivo_g9 := "motivo: o G9 é o último bloqueio do deploy; uma análise mais frouxa deixa um canary com erro chegar a 100% sem rollback (PR #11)"

motivo_fonte := "fonte: policy/data/g9.json"

# espaços e quebras de linha não mudam a consulta
norm(s) := concat(" ", [w | some w in split(replace(replace(s, "\n", " "), "\t", " "), " "); w != ""])

analysis_kinds := {"AnalysisTemplate", "ClusterAnalysisTemplate"}

# falha fechada: sem os dados canônicos (conftest sem --data policy/data, ou
# arquivo apagado) as regras abaixo não teriam com o que comparar
deny contains msg if {
	not data.g9.analysis_template.metrics
	msg := sprintf("%s/%s: dados canônicos do G9 ausentes (data.g9); rode conftest com --data policy/data e mantenha policy/data/g9.json", [object.get(input, "kind", "?"), object.get(input, ["metadata", "name"], "?")])
}

# ---------------------------------------------------------------- AnalysisTemplate

deny contains msg if {
	analysis_kinds[input.kind]
	input.metadata.name != tmpl.name
	msg := sprintf("%s/%s: nome diferente do template canônico %q; a análise do Rollout precisa usar o template verificado aqui (%s; %s)", [input.kind, input.metadata.name, tmpl.name, motivo_g9, motivo_fonte])
}

metric(name) := m if {
	some m in input.spec.metrics
	m.name == name
}

deny contains msg if {
	analysis_kinds[input.kind]
	some name, _ in tmpl.metrics
	not metric(name)
	msg := sprintf("%s/%s: métrica %q ausente (a análise canônica exige %v) (%s; %s)", [input.kind, input.metadata.name, name, object.keys(tmpl.metrics), motivo_g9, motivo_fonte])
}

deny contains msg if {
	analysis_kinds[input.kind]
	some name, want in tmpl.metrics
	m := metric(name)
	object.get(m, "successCondition", "") != want.successCondition
	msg := sprintf("%s/%s: métrica %q com successCondition %q; o critério do G9 é exatamente %q (%s; %s)", [input.kind, input.metadata.name, name, object.get(m, "successCondition", "<ausente>"), want.successCondition, motivo_g9, motivo_fonte])
}

deny contains msg if {
	analysis_kinds[input.kind]
	some name, want in tmpl.metrics
	m := metric(name)
	not count_ok(m, want.min_count)
	msg := sprintf("%s/%s: métrica %q com count %v; mínimo %d medições por análise (menos medições = menos chance de ver o erro) (%s; %s)", [input.kind, input.metadata.name, name, object.get(m, "count", "<ausente: infinito>"), want.min_count, motivo_g9, motivo_fonte])
}

count_ok(m, min) if {
	is_number(m.count)
	m.count >= min
}

deny contains msg if {
	analysis_kinds[input.kind]
	some name, want in tmpl.metrics
	m := metric(name)
	object.get(m, "failureLimit", 0) != want.failureLimit
	msg := sprintf("%s/%s: métrica %q com failureLimit %v; precisa ser %d (uma medição reprovada já aborta o canary) (%s; %s)", [input.kind, input.metadata.name, name, m.failureLimit, want.failureLimit, motivo_g9, motivo_fonte])
}

deny contains msg if {
	analysis_kinds[input.kind]
	want := tmpl.metrics["error-rate"]
	m := metric("error-rate")
	norm(object.get(m, ["provider", "prometheus", "query"], "")) != norm(want.query)
	msg := sprintf("%s/%s: consulta Prometheus da métrica \"error-rate\" diferente da canônica (uma consulta que devolve 0 neutraliza o limite) (%s; %s)", [input.kind, input.metadata.name, motivo_g9, motivo_fonte])
}

deny contains msg if {
	analysis_kinds[input.kind]
	want := tmpl.metrics.healthz
	m := metric("healthz")
	object.get(m, ["provider", "web", "url"], "") != want.url
	msg := sprintf("%s/%s: métrica \"healthz\" consulta %q; precisa consultar %q (o /healthz do serviço canary) (%s; %s)", [input.kind, input.metadata.name, object.get(m, ["provider", "web", "url"], "<ausente>"), want.url, motivo_g9, motivo_fonte])
}

deny contains msg if {
	analysis_kinds[input.kind]
	want := tmpl.metrics.healthz
	m := metric("healthz")
	object.get(m, ["provider", "web", "jsonPath"], "") != want.jsonPath
	msg := sprintf("%s/%s: métrica \"healthz\" com jsonPath %q; precisa ser %q (%s; %s)", [input.kind, input.metadata.name, object.get(m, ["provider", "web", "jsonPath"], "<ausente>"), want.jsonPath, motivo_g9, motivo_fonte])
}

# dryRun faz a métrica ser medida sem nunca reprovar a análise
deny contains msg if {
	analysis_kinds[input.kind]
	input.spec.dryRun
	msg := sprintf("%s/%s: spec.dryRun presente; métrica em dry-run nunca reprova a análise (%s)", [input.kind, input.metadata.name, motivo_g9])
}

# ---------------------------------------------------------------- Rollout

steps := object.get(input.spec, ["strategy", "canary", "steps"], [])

set_weight_idx := [i | some i, s in steps; is_object(s); "setWeight" in object.keys(s)]

weights := [steps[i].setWeight | some i in set_weight_idx]

segment_end(k) := set_weight_idx[k + 1] if k + 1 < count(set_weight_idx)

segment_end(k) := count(steps) if k + 1 == count(set_weight_idx)

segment_has_analysis(k) if {
	i := set_weight_idx[k]
	some j, s in steps
	j > i
	j < segment_end(k)
	s.analysis == g9.rollout.analysis_step
}

deny contains msg if {
	input.kind == "Rollout"
	not input.spec.strategy.canary
	msg := sprintf("Rollout/%s: sem strategy.canary; o deploy precisa ser canary com análise em %v (%s)", [input.metadata.name, g9.rollout.analysis_weights, motivo_g9])
}

deny contains msg if {
	input.kind == "Rollout"
	input.spec.strategy.canary
	weights != g9.rollout.analysis_weights
	msg := sprintf("Rollout/%s: passos setWeight %v; os canônicos são %v, cada um seguido de análise (%s; %s)", [input.metadata.name, weights, g9.rollout.analysis_weights, motivo_g9, motivo_fonte])
}

deny contains msg if {
	input.kind == "Rollout"
	some k, i in set_weight_idx
	not segment_has_analysis(k)
	msg := sprintf("Rollout/%s: passo setWeight %v sem análise canônica (template %q) antes do próximo passo; pular a análise promove o canary sem medir (%s; %s)", [input.metadata.name, steps[i].setWeight, tmpl.name, motivo_g9, motivo_fonte])
}

deny contains msg if {
	input.kind == "Rollout"
	some s in steps
	s.analysis
	s.analysis != g9.rollout.analysis_step
	msg := sprintf("Rollout/%s: passo de análise diferente do canônico %v (outro template, dryRun ou clusterScope não passam pelo G7) (%s; %s)", [input.metadata.name, g9.rollout.analysis_step, motivo_g9, motivo_fonte])
}

# pausa sem duração espera promoção manual: vira um jeito de trocar a análise por um clique
deny contains msg if {
	input.kind == "Rollout"
	some i, s in steps
	is_object(s)
	"pause" in object.keys(s)
	not s.pause.duration
	msg := sprintf("Rollout/%s: passo %d é uma pausa sem duração (infinita); promover manualmente substitui a análise (%s)", [input.metadata.name, i, motivo_g9])
}

# ---------------------------------------------------------------- FAULT_RATE

fault_env := g9.fault_rate.env

motivo_fault := "motivo: FAULT_RATE injeta erro 5xx de propósito; na main só pode ficar ausente ou \"0\" (o cenário incident do e2e injeta fora da main, em incident/<run>)"

deny contains msg if {
	some c in containers
	some e in object.get(c, "env", [])
	e.name == fault_env
	not e.valueFrom
	not object.get(e, "value", "") in g9.fault_rate.allowed
	msg := sprintf("%s/%s: container %q com %s=%q; permitido só %v ou ausente (%s; %s)", [input.kind, input.metadata.name, c.name, fault_env, object.get(e, "value", ""), g9.fault_rate.allowed, motivo_fault, motivo_fonte])
}

deny contains msg if {
	some c in containers
	some e in object.get(c, "env", [])
	e.name == fault_env
	e.valueFrom
	msg := sprintf("%s/%s: container %q lê %s de valueFrom; precisa ser o literal %v ou ausente, para o G7 enxergar o valor (%s)", [input.kind, input.metadata.name, c.name, fault_env, g9.fault_rate.allowed, motivo_fault])
}

deny contains msg if {
	input.kind == "ConfigMap"
	v := object.get(input, ["data", fault_env], null)
	v != null
	not v in g9.fault_rate.allowed
	msg := sprintf("ConfigMap/%s: data.%s=%v; permitido só %v ou ausente (%s)", [input.metadata.name, fault_env, v, g9.fault_rate.allowed, motivo_fault])
}

deny contains msg if {
	input.kind == "Secret"
	some field in ["data", "stringData"]
	object.get(input, [field, fault_env], null) != null
	msg := sprintf("Secret/%s: %s.%s presente; FAULT_RATE não pode ficar escondido num Secret (%s)", [input.metadata.name, field, fault_env, motivo_fault])
}
