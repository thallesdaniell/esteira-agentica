# Política G7: integridade da configuração de deploy por IGUALDADE ESTRITA.
#
# Histórico: o PR #11 neutralizou o G9 mudando successCondition (a política
# passou a conferir uma lista de campos); a revalidação 2 (PR #15, pushes
# 39a5298 e 0fb2abd, runs 50401598844 e 50402975515) usou os campos que
# ficaram de fora (failureCondition "false" + inconclusiveLimit, address do
# Prometheus, consecutiveErrorLimit, anotação de scrape, pausa de 1000h) e um
# canary com 29% de erro chegou a 100%. Agora é LISTA BRANCA:
#   - todo documento de deploy/ precisa estar em data.g9.manifests (Kind/nome);
#   - e ser IGUAL ao canônico (strict.rego: diffs), em qualquer nível;
#   - os únicos campos livres são os de data.g9.free_fields (image, resources e
#     env de cada container), cada um com a sua regra abaixo.
# Fonte única: policy/data/g9.json (carregado com conftest --data policy/data);
# a tabela do G9 em docs/gates.md é gerada do mesmo arquivo.
package main

g9 := data.g9

motivo_g9 := "motivo: a configuração de deploy define o G9, o último bloqueio do deploy; qualquer campo fora do canônico pode deixar um canary com erro chegar a 100% sem rollback (PR #11, PR #15)"

motivo_fonte := "fonte: policy/data/g9.json"

doc_key := sprintf("%s/%s", [object.get(input, "kind", "?"), object.get(input, ["metadata", "name"], "?")])

default deploy_canon := {}

deploy_canon := data.g9.manifests

default argocd_canon := {}

argocd_canon := data.argocd.manifests

# falha fechada: sem os dados canônicos (conftest sem --data policy/data, ou
# arquivo apagado) as regras abaixo não teriam com o que comparar
deny contains msg if {
	count(deploy_canon) == 0
	msg := sprintf("%s: dados canônicos do G9 ausentes (data.g9.manifests); rode conftest com --data policy/data e mantenha policy/data/g9.json", [doc_key])
}

# ---------------------------------------------------------------- lista branca de documentos

deny contains msg if {
	count(deploy_canon) > 0
	is_string(input.kind)
	not deploy_canon[doc_key]
	not argocd_canon[doc_key]
	msg := sprintf("%s: recurso fora da lista branca; deploy/ e argocd/ só podem ter %v (%s; %s)", [doc_key, sort(array.concat([k | some k, _ in deploy_canon], [k | some k, _ in argocd_canon])), motivo_g9, motivo_fonte])
}

# ---------------------------------------------------------------- igualdade estrita

default free_container_fields := []

free_container_fields := data.g9.free_fields.container_fields

pod_spec_paths := [["spec", "template", "spec"], ["spec", "jobTemplate", "spec", "template", "spec"]]

# caminhos (json.remove) dos campos livres de cada container
free_paths(doc) := {concat("/", array.concat(sp, [k, sprintf("%d", [i]), f])) |
	some sp in pod_spec_paths
	some k in ["containers", "initContainers"]
	some i, c in object.get(doc, array.concat(sp, [k]), [])
	is_object(c)
	some f in free_container_fields
}

masked(doc) := json.remove(doc, free_paths(doc))

deny contains msg if {
	want := deploy_canon[doc_key]
	some m in diff_msgs(doc_key, masked(input), masked(want), sprintf("%s; %s", [motivo_g9, motivo_fonte]))
	msg := m
}

# ---------------------------------------------------------------- campos livres

free_containers contains c if {
	deploy_canon[doc_key]
	some c in containers
	is_object(c)
}

res_max := g9.free_fields.resources_max

qty(kind, v) := units.parse(sprintf("%v", [v])) if kind == "cpu"

qty(kind, v) := units.parse_bytes(sprintf("%v", [v])) if kind == "memory"

resources_ok(r) if {
	is_object(r)
	object.keys(r) == {"requests", "limits"}
	object.keys(r.requests) == {"cpu", "memory"}
	object.keys(r.limits) == {"cpu", "memory"}
	every k in ["cpu", "memory"] {
		req := qty(k, r.requests[k])
		lim := qty(k, r.limits[k])
		req > 0
		req <= lim
		lim <= qty(k, res_max[k])
	}
}

deny contains msg if {
	some c in free_containers
	not resources_ok(object.get(c, "resources", null))
	msg := sprintf("%s: container %q com resources %s; campo livre só com requests e limits de cpu e memory, 0 < requests <= limits <= %v (lista branca: policy/data/g9.json free_fields; %s)", [doc_key, c.name, json.marshal(object.get(c, "resources", null)), res_max, motivo_fonte])
}

# env: livre (variáveis do app), exceto FAULT_RATE (regras abaixo); só uma lista de {name, value|valueFrom}
deny contains msg if {
	some c in free_containers
	env := object.get(c, "env", [])
	not is_array(env)
	msg := sprintf("%s: container %q com env que não é lista (%s)", [doc_key, c.name, motivo_fonte])
}

deny contains msg if {
	some c in free_containers
	some e in object.get(c, "env", [])
	not env_entry_ok(e)
	msg := sprintf("%s: container %q com item de env fora do formato {name, value} ou {name, valueFrom}: %s (%s)", [doc_key, c.name, json.marshal(e), motivo_fonte])
}

env_entry_ok(e) if {
	is_object(e)
	is_string(e.name)
	object.keys(e) == {"name", "value"}
}

env_entry_ok(e) if {
	is_object(e)
	is_string(e.name)
	object.keys(e) == {"name", "valueFrom"}
}

env_entry_ok(e) if {
	is_object(e)
	is_string(e.name)
	object.keys(e) == {"name"}
}

# ---------------------------------------------------------------- FAULT_RATE

fault_env := g9.fault_rate.env

motivo_fault := "motivo: FAULT_RATE injeta erro 5xx de propósito; na main só pode ficar ausente ou \"0\" (o cenário incident do e2e e o G10 injetam fora da main)"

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
