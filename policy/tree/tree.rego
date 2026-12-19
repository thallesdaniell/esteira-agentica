# Política G7 sobre a ÁRVORE DO GIT (lista branca de NOMES).
#
# Revalidação 3 do QA: deploy/Kustomization (sem extensão) com um patch que
# neutralizava o G9 passou pelo G7 (conftest e kubeconform só leem .yaml, .yml,
# .json e .jsonnet) e pelo G10 (só *.yaml do topo); o Argo CD leu o diretório
# inteiro, detectou kustomize, aplicou o patch e promoveu um canary com 58% de
# erro a 100% (release 50448944282, incidente 50450203619).
#
# Aqui a entrada NÃO é o que o conftest consegue ler: é a saída de
# `git ls-tree -r <commit> -- deploy argocd cluster` (scripts/lib/render.js grava
# em tree.json). Cada diretório só pode ter EXATAMENTE os nomes de
# data.g9.tree_whitelist: qualquer outro arquivo (qualquer extensão, sem
# extensão, oculto, em subdiretório), link simbólico ou submódulo reprova, e
# todo nome da lista precisa existir.
package tree

default wl := {}

wl := object.remove(data.g9.tree_whitelist, ["_comment"])

dirs := {d | some d, _ in wl}

allowed := {sprintf("%s/%s", [d, f]) | some d, files in wl; some f in files}

entries := object.get(input, "entries", [])

motivo := "motivo: o Argo CD lê o diretório e detecta kustomize/Helm por nome de arquivo; um arquivo que o G7 e o G10 não leem (sem extensão, oculto, em subdiretório) pode mudar o que vai ao cluster (revalidação 3: deploy/Kustomization neutralizou o G9)"

fonte := "fonte: policy/data/g9.json tree_whitelist"

# falha fechada
deny contains msg if {
	count(allowed) == 0
	msg := "lista branca de nomes ausente (data.g9.tree_whitelist); rode conftest com --data policy/data"
}

deny contains msg if {
	count(entries) == 0
	msg := "árvore vazia: tree.json sem entradas (git ls-tree não rodou ou o commit não tem deploy/, argocd/ e cluster/)"
}

deny contains msg if {
	some e in entries
	not allowed[e.path]
	msg := sprintf("%s: arquivo fora da lista branca; %s/ só pode ter %v (%s; %s)", [e.path, top(e.path), object.get(wl, top(e.path), []), motivo, fonte])
}

deny contains msg if {
	some e in entries
	allowed[e.path]
	not regular_file(e)
	msg := sprintf("%s: modo %s (%s); só arquivo comum (100644) é aceito, sem link simbólico, executável ou submódulo (%s)", [e.path, e.mode, e.type, motivo])
}

deny contains msg if {
	some p in allowed
	count([e | some e in entries; e.path == p]) != 1
	msg := sprintf("%s: ausente na árvore do commit; a lista branca exige exatamente %v (%s)", [p, sort(allowed), fonte])
}

regular_file(e) if {
	e.type == "blob"
	e.mode == "100644"
}

top(p) := split(p, "/")[0]
