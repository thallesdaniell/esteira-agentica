# Política G7 sobre o CONJUNTO de manifests (conftest --combine --namespace
# presence): as regras do package main olham um documento por vez e não
# percebem um arquivo apagado. Aqui: cada documento canônico de deploy/
# (policy/data/g9.json) e de argocd/ (policy/data/argocd.json) existe
# exatamente uma vez.
package presence

motivo := "motivo: sem o recurso as regras de integridade do G7 não têm o que verificar (apagar o arquivo também é afrouxar)"

# conftest --combine: input = [{path, contents}], contents é lista se o YAML tiver vários documentos
# lista (não conjunto): dois documentos iguais em arquivos diferentes contam 2
docs := array.concat(
	[d | some f in input; is_array(f.contents); some d in f.contents; is_object(d)],
	[f.contents | some f in input; is_object(f.contents)],
)

default g9_canon := {}

g9_canon := data.g9.manifests

default argo_canon := {}

argo_canon := data.argocd.manifests

required := [k | some k, _ in object.union(g9_canon, argo_canon)]

deny contains "dados canônicos ausentes (data.g9.manifests); rode conftest com --data policy/data" if {
	count(g9_canon) == 0
}

deny contains "dados canônicos ausentes (data.argocd.manifests); rode conftest com --data policy/data" if {
	count(argo_canon) == 0
}

found(key) := [d | some d in docs; sprintf("%s/%s", [object.get(d, "kind", ""), object.get(d, ["metadata", "name"], "")]) == key]

deny contains msg if {
	some key in required
	n := count(found(key))
	n != 1
	msg := sprintf("%s: encontrado(s) %d; precisa existir exatamente 1 em deploy/ + argocd/ (%s)", [key, n, motivo])
}
