# Política G7 sobre argocd/ (correção do PR #11, que removeu signatureKeys do
# AppProject e passou em G1-G8). Valores canônicos em policy/data/argocd.json.
# O mesmo conjunto roda no bootstrap.sh e no e2e.sh antes de instalar
# (scripts/check-argocd.sh), para nunca registrar no cluster um AppProject que
# aceite commit sem a assinatura do release.
package main

argo := data.argocd

motivo_assinatura := "motivo: signatureKeys é o que faz o Argo CD recusar commit sem a assinatura do release em env/sandbox; sem ela, push direto no branch chega ao cluster sem G1-G8"

motivo_app := "motivo: a Application precisa seguir só o branch promovido e assinado pelo release, no AppProject que verifica a assinatura"

motivo_argo_fonte := "fonte: policy/data/argocd.json"

upper_ids(ids) := {upper(k) | some k in ids}

# falha fechada: sem policy/data/argocd.json as regras abaixo não comparariam nada
deny contains msg if {
	not data.argocd.release_key_ids
	msg := sprintf("%s/%s: dados canônicos de argocd/ ausentes (data.argocd); rode conftest com --data policy/data e mantenha policy/data/argocd.json", [object.get(input, "kind", "?"), object.get(input, ["metadata", "name"], "?")])
}

# ---------------------------------------------------------------- AppProject

project_key_ids := {upper(object.get(k, "keyID", "")) | some k in object.get(input.spec, "signatureKeys", [])}

deny contains msg if {
	input.kind == "AppProject"
	input.metadata.name != argo.project
	msg := sprintf("AppProject/%s: nome diferente do canônico %q; a Application só é verificada no AppProject %q (%s; %s)", [input.metadata.name, argo.project, argo.project, motivo_app, motivo_argo_fonte])
}

deny contains msg if {
	input.kind == "AppProject"
	project_key_ids != upper_ids(argo.release_key_ids)
	msg := sprintf("AppProject/%s: signatureKeys %v; precisa ser exatamente %v, a chave do release (%s; %s)", [input.metadata.name, sort(project_key_ids), argo.release_key_ids, motivo_assinatura, motivo_argo_fonte])
}

# ---------------------------------------------------------------- Application

app_checks := [
	["spec.project", ["spec", "project"], argo.project],
	["spec.source.repoURL", ["spec", "source", "repoURL"], argo.repo_url],
	["spec.source.targetRevision", ["spec", "source", "targetRevision"], argo.target_revision],
	["spec.source.path", ["spec", "source", "path"], argo.path],
	["spec.destination.namespace", ["spec", "destination", "namespace"], argo.destination_namespace],
]

deny contains msg if {
	input.kind == "Application"
	some chk in app_checks
	got := object.get(input, chk[1], "<ausente>")
	got != chk[2]
	msg := sprintf("Application/%s: %s = %q; precisa ser %q (%s; %s)", [input.metadata.name, chk[0], got, chk[2], motivo_app, motivo_argo_fonte])
}

# multi-source (spec.sources) contornaria a checagem de spec.source
deny contains msg if {
	input.kind == "Application"
	input.spec.sources
	msg := sprintf("Application/%s: spec.sources (multi-source) não é permitido; use só spec.source canônico (%s)", [input.metadata.name, motivo_app])
}

deny contains msg if {
	input.kind == "Application"
	input.metadata.name != argo.application
	msg := sprintf("Application/%s: nome diferente do canônico %q (%s; %s)", [input.metadata.name, argo.application, motivo_app, motivo_argo_fonte])
}
