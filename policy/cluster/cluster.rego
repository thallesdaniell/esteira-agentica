# Política G7 sobre cluster/ (values dos charts do sandbox), por IGUALDADE
# ESTRITA com policy/data/cluster.json. Roda com o conjunto dos arquivos:
#   conftest test cluster/ --combine --namespace cluster --policy policy/ --data policy/data
# Os values decidem o que o G9 mede: Service e porta do Prometheus (o address
# do AnalysisTemplate), intervalo e descoberta do scrape (anotações dos pods),
# o controller do Argo Rollouts e a verificação GPG do Argo CD. A revalidação 2
# do QA (PR #15) mostrou que mudar só o lado do cluster já basta para o G9
# medir nada. Arquivo a mais, a menos ou com qualquer campo diferente reprova.
# scripts/check-argocd.sh roda esta política antes de instalar (bootstrap.sh,
# e2e.sh, g10.sh).
package cluster

import data.main.diff_msgs

default canon := {}

canon := data.cluster_canonical.values

motivo := "motivo: os values do Prometheus, do Argo Rollouts e do Argo CD mudam o que o G9 mede e o que o Argo CD aceita; só a configuração canônica é instalada (PR #15)"

fonte := "fonte: policy/data/cluster.json"

base(p) := parts[count(parts) - 1] if parts := split(p, "/")

files := {base(f.path): f.contents | some f in input}

deny contains msg if {
	count(canon) == 0
	msg := "dados canônicos de cluster/ ausentes (data.cluster_canonical.values); rode conftest com --data policy/data e mantenha policy/data/cluster.json"
}

deny contains msg if {
	count(canon) > 0
	some name, _ in files
	not canon[name]
	msg := sprintf("cluster/%s: arquivo fora da lista branca; cluster/ só pode ter %v (%s; %s)", [name, sort([k | some k, _ in canon]), motivo, fonte])
}

deny contains msg if {
	some name, _ in canon
	not files[name]
	msg := sprintf("cluster/%s: ausente; o canônico exige o arquivo (%s; %s)", [name, motivo, fonte])
}

deny contains msg if {
	some name, want in canon
	got := files[name]
	some m in diff_msgs(sprintf("cluster/%s", [name]), got, want, sprintf("%s; %s", [motivo, fonte]))
	msg := m
}
