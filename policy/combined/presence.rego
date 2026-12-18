# Política G7 sobre o CONJUNTO de manifests (conftest --combine --namespace
# presence): as regras do package main olham um documento por vez e não
# percebem um arquivo apagado. Aqui: o AnalysisTemplate canônico, o Rollout,
# o AppProject e a Application existem exatamente uma vez.
package presence

motivo := "motivo: sem o recurso as regras de integridade do G7 não têm o que verificar (apagar o arquivo também é afrouxar)"

# conftest --combine: input = [{path, contents}], contents é lista se o YAML tiver vários documentos
# lista (não conjunto): dois documentos iguais em arquivos diferentes contam 2
docs := array.concat(
	[d | some f in input; is_array(f.contents); some d in f.contents; is_object(d)],
	[f.contents | some f in input; is_object(f.contents)],
)

required := [
	["AnalysisTemplate", data.g9.analysis_template.name],
	["Rollout", data.g9.rollout.name],
	["AppProject", data.argocd.project],
	["Application", data.argocd.application],
]

deny contains "dados canônicos ausentes (data.g9 / data.argocd); rode conftest com --data policy/data" if {
	not data.g9.rollout.name
}

deny contains "dados canônicos ausentes (data.argocd); rode conftest com --data policy/data" if {
	not data.argocd.project
}

found(kind, name) := [d | some d in docs; d.kind == kind; d.metadata.name == name]

deny contains msg if {
	some r in required
	n := count(found(r[0], r[1]))
	n != 1
	msg := sprintf("%s/%s: encontrado(s) %d; precisa existir exatamente 1 em deploy/ + argocd/ (%s)", [r[0], r[1], n, motivo])
}
