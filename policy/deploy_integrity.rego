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
#   - o único campo livre é a imagem de cada container do Rollout do app
#     (data.g9.free_fields; o formato, só o app por digest, é de workloads.rego);
#     desde a correção 5 a imagem do loadgen (medidor externo) é estrita. Desde a correção 4
#     resources e env também são comparados por igualdade estrita: NODE_OPTIONS,
#     PORT ou TARGET_URL diferentes reprovam; FAULT_RATE pode ficar ausente ou "0";
#   - documento sem kind reprova (um kustomization.yaml colado num manifesto).
# A lista branca de NOMES de arquivo (deploy/Kustomization, Chart.yaml, oculto,
# subdiretório) fica em policy/tree/tree.rego, sobre git ls-tree.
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

# correção 5: campo livre só nos documentos listados (o Rollout do app). O loadgen
# é o medidor externo do G9: a imagem dele é comparada por igualdade estrita.
default free_docs := []

free_docs := data.g9.free_fields.docs

pod_spec_paths := [["spec", "template", "spec"], ["spec", "jobTemplate", "spec", "template", "spec"]]

# caminhos (json.remove) dos campos livres de cada container
free_paths(doc) := {concat("/", array.concat(sp, [k, sprintf("%d", [i]), f])) |
	sprintf("%s/%s", [object.get(doc, "kind", "?"), object.get(doc, ["metadata", "name"], "?")]) in free_docs
	some sp in pod_spec_paths
	some k in ["containers", "initContainers"]
	some i, c in object.get(doc, array.concat(sp, [k]), [])
	is_object(c)
	some f in free_container_fields
}

# FAULT_RATE pode ficar ausente ou "0" na main: a entrada {name: FAULT_RATE,
# value: "0"} sai do env dos DOIS lados antes de comparar. Qualquer outro valor
# continua no env e reprova (aqui e na regra própria do FAULT_RATE abaixo).
fault_env_ok(e) if {
	is_object(e)
	object.keys(e) == {"name", "value"}
	e.name == data.g9.fault_rate.env
	e.value in data.g9.fault_rate.allowed
}

env_ops(doc) := [{"op": "replace", "path": concat("/", array.concat([""], array.concat(sp, [k, sprintf("%d", [i]), "env"]))), "value": [e | some e in c.env; not fault_env_ok(e)]} |
	some sp in pod_spec_paths
	some k in ["containers", "initContainers"]
	some i, c in object.get(doc, array.concat(sp, [k]), [])
	is_object(c)
	is_array(c.env)
]

masked(doc) := json.patch(json.remove(doc, free_paths(doc)), env_ops(doc))

deny contains msg if {
	want := deploy_canon[doc_key]
	some m in diff_msgs(doc_key, masked(input), masked(want), sprintf("%s; %s", [motivo_g9, motivo_fonte]))
	msg := m
}

# YAML sem kind: o Argo CD não aplicaria como recurso, mas o G7 não pode deixar
# passar algo que ele não sabe o que é (ex.: um kustomization.yaml sem apiVersion)
deny contains msg if {
	count(deploy_canon) > 0
	is_object(input)
	not is_string(object.get(input, "kind", null))
	msg := sprintf("documento sem kind (chaves %v): só os documentos de policy/data/g9.json e policy/data/argocd.json são aceitos (%s; %s)", [sort(object.keys(input)), motivo_g9, motivo_fonte])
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
