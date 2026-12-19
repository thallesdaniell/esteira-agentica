# Política G7 sobre argocd/ (Application e AppProject) por IGUALDADE ESTRITA com
# policy/data/argocd.json (manifests). O PR #11 removeu signatureKeys do
# AppProject; com lista branca, qualquer campo novo (outra chave, sourceRepos,
# destinations, syncWindows, um segundo source...) também reprova.
# O mesmo conjunto roda no bootstrap.sh, no e2e.sh e no g10.sh antes de
# instalar (scripts/check-argocd.sh), para nunca registrar no cluster um
# AppProject que aceite commit sem a assinatura do release.
package main

argo := data.argocd

motivo_assinatura := "motivo: signatureKeys é o que faz o Argo CD recusar commit sem a assinatura do release em env/sandbox; sem ela (ou com outra chave), push direto no branch chega ao cluster sem G1-G8"

motivo_app := "motivo: a Application precisa seguir só o branch promovido e assinado pelo release, no AppProject que verifica a assinatura"

motivo_argo_fonte := "fonte: policy/data/argocd.json"

# falha fechada: sem policy/data/argocd.json as regras abaixo não comparariam nada
deny contains msg if {
	count(argocd_canon) == 0
	msg := sprintf("%s/%s: dados canônicos de argocd/ ausentes (data.argocd.manifests); rode conftest com --data policy/data e mantenha policy/data/argocd.json", [object.get(input, "kind", "?"), object.get(input, ["metadata", "name"], "?")])
}

argo_motivo := motivo_assinatura if input.kind == "AppProject"

else := motivo_app

deny contains msg if {
	want := argo.manifests[doc_key]
	some m in diff_msgs(doc_key, input, want, sprintf("%s; %s", [argo_motivo, motivo_argo_fonte]))
	msg := m
}

# mensagem dedicada para a chave (a mais sensível): o keyID da rotação atual
project_key_ids := {object.get(k, "keyID", "") | some k in object.get(input.spec, "signatureKeys", [])}

deny contains msg if {
	input.kind == "AppProject"
	project_key_ids != {k | some k in argo.release_key_ids}
	msg := sprintf("AppProject/%s: signatureKeys %v; precisa ser exatamente %v, a chave atual do release (chaves revogadas: %v) (%s; %s)", [input.metadata.name, sort(project_key_ids), argo.release_key_ids, [k.key_id | some k in argo.revoked_keys], motivo_assinatura, motivo_argo_fonte])
}
