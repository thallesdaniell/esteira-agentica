# Testes da política de argocd/ por igualdade estrita. Fixtures = os documentos
# canônicos de policy/data/argocd.json (manifests).
package main

a := data.argocd

good_project := a.manifests["AppProject/sandbox"]

good_app := a.manifests["Application/web"]

test_canonical_project_passes if {
	count(deny) == 0 with input as good_project
}

test_canonical_app_passes if {
	count(deny) == 0 with input as good_app
}

test_project_key_is_the_rotated_one if {
	good_project.spec.signatureKeys == [{"keyID": a.release_key.key_id}]
	a.release_key_ids == [a.release_key.key_id]
	endswith(a.release_key.fingerprint, a.release_key.key_id)
}

# chave revogada (assinou 993de99 e b8f6275): volta da chave antiga reprova
test_project_revoked_key_denied if {
	some old in a.revoked_keys
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/signatureKeys/0/keyID", "value": old.key_id}])
	denied_with(inp, sprintf("spec.signatureKeys[0].keyID = %q; o canônico é %q", [old.key_id, a.release_key.key_id]))
	denied_with(inp, "chaves revogadas")
}

# com lista branca, keyID em minúsculas também é outro valor
test_project_key_id_lowercase_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/signatureKeys/0/keyID", "value": lower(a.release_key.key_id)}])
	denied_with(inp, "spec.signatureKeys[0].keyID")
}

# PR #11: AppProject sem signatureKeys
test_pr11_project_without_signature_keys_denied if {
	inp := json.remove(good_project, ["spec/signatureKeys"])
	denied_with(inp, "AppProject/sandbox: spec.signatureKeys ausente")
	denied_with(inp, "signatureKeys []")
}

test_project_empty_signature_keys_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/signatureKeys", "value": []}])
	denied_with(inp, "spec.signatureKeys com 0 item(ns)")
}

test_project_extra_key_denied if {
	inp := json.patch(good_project, [{"op": "add", "path": "/spec/signatureKeys/-", "value": {"keyID": "0123456789ABCDEF"}}])
	denied_with(inp, "spec.signatureKeys[1]: campo fora da lista branca (valor {\"keyID\":\"0123456789ABCDEF\"}")
}

test_project_other_key_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/signatureKeys/0/keyID", "value": "0123456789ABCDEF"}])
	denied_with(inp, "precisa ser exatamente")
}

test_project_extra_source_repo_denied if {
	inp := json.patch(good_project, [{"op": "add", "path": "/spec/sourceRepos/-", "value": "*"}])
	denied_with(inp, "spec.sourceRepos[1]: campo fora da lista branca (valor \"*\"")
}

test_project_cluster_resources_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/clusterResourceWhitelist", "value": [{"group": "*", "kind": "*"}]}])
	denied_with(inp, "spec.clusterResourceWhitelist")
}

test_project_renamed_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/metadata/name", "value": "default"}])
	denied_with(inp, "AppProject/default: recurso fora da lista branca")
}

test_app_target_revision_main_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/source/targetRevision", "value": "main"}])
	denied_with(inp, "spec.source.targetRevision = \"main\"; o canônico é \"env/sandbox\"")
}

test_app_target_revision_missing_denied if {
	inp := json.remove(good_app, ["spec/source/targetRevision"])
	denied_with(inp, "spec.source.targetRevision ausente; o canônico exige \"env/sandbox\"")
}

test_app_other_repo_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/source/repoURL", "value": "https://github.com/fork/esteira-agentica.git"}])
	denied_with(inp, "spec.source.repoURL")
}

test_app_project_default_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/project", "value": "default"}])
	denied_with(inp, "spec.project = \"default\"")
}

test_app_other_path_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/source/path", "value": "outro"}])
	denied_with(inp, "spec.source.path")
}

test_app_other_namespace_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/destination/namespace", "value": "kube-system"}])
	denied_with(inp, "spec.destination.namespace")
}

test_app_multi_source_denied if {
	inp := json.patch(good_app, [{"op": "add", "path": "/spec/sources", "value": [{"repoURL": "https://example.com/x.git", "targetRevision": "main", "path": "deploy"}]}])
	denied_with(inp, "spec.sources: campo fora da lista branca")
}

test_app_ignore_differences_denied if {
	# ignoreDifferences no Rollout deixaria o Argo CD ignorar mudanças na estratégia
	inp := json.patch(good_app, [{"op": "add", "path": "/spec/ignoreDifferences", "value": [{"group": "argoproj.io", "kind": "Rollout", "jsonPointers": ["/spec/strategy"]}]}])
	denied_with(inp, "spec.ignoreDifferences: campo fora da lista branca")
}

test_app_renamed_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/metadata/name", "value": "web2"}])
	denied_with(inp, "Application/web2: recurso fora da lista branca")
}

test_missing_argocd_data_denied if {
	some msg in deny with input as good_app with data.argocd as null
	contains(msg, "dados canônicos de argocd/ ausentes")
}

# ------------------------------------------------------------ correção 4: renderizador fixo
# Revalidação 3 do QA: deploy/Kustomization (sem extensão) fez o Argo CD detectar
# kustomize e aplicar um patch que neutralizou o G9 (release 50448944282,
# incidente 50450203619). A Application declara source.directory explícito:
# tipo Directory (desliga a detecção de kustomize/Helm), sem recursão, e só os 4
# manifestos de data.g9.tree_whitelist.deploy.

expected_include := sprintf("{%s}", [concat(",", data.g9.tree_whitelist.deploy)])

test_canonical_app_has_fixed_directory_renderer if {
	good_app.spec.source.directory == {"recurse": false, "include": expected_include}
	expected_include == "{analysis-template.yaml,loadgen.yaml,rollout.yaml,services.yaml}"
}

test_app_without_source_directory_denied if {
	inp := json.patch(good_app, [{"op": "remove", "path": "/spec/source/directory"}])
	denied_with(inp, "spec.source.directory ausente")
}

test_app_directory_recurse_true_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/source/directory/recurse", "value": true}])
	denied_with(inp, "spec.source.directory.recurse = true")
}

test_app_directory_include_kustomization_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/source/directory/include", "value": "{analysis-template.yaml,loadgen.yaml,rollout.yaml,services.yaml,Kustomization}"}])
	denied_with(inp, "spec.source.directory.include")
}

test_app_directory_include_glob_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/source/directory/include", "value": "*"}])
	denied_with(inp, "spec.source.directory.include")
}

test_app_kustomize_source_denied if {
	inp := json.patch(good_app, [{"op": "add", "path": "/spec/source/kustomize", "value": {"patches": []}}])
	denied_with(inp, "spec.source.kustomize: campo fora da lista branca")
}

test_app_helm_source_denied if {
	inp := json.patch(good_app, [{"op": "add", "path": "/spec/source/helm", "value": {"valueFiles": ["values.yaml"]}}])
	denied_with(inp, "spec.source.helm: campo fora da lista branca")
}

# o include da Application é derivado da lista branca de nomes (uma fonte só)
test_app_include_must_match_tree_whitelist if {
	some msg in deny with input as good_app with data.g9.tree_whitelist.deploy as ["rollout.yaml"]
	contains(msg, "include")
	contains(msg, "tree_whitelist")
}
