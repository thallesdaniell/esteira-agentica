# Testes da política de argocd/ (um negativo por regra). Fixtures a partir de policy/data/argocd.json.
package main

a := data.argocd

good_project := {
	"apiVersion": "argoproj.io/v1alpha1", "kind": "AppProject",
	"metadata": {"name": a.project, "namespace": "argocd"},
	"spec": {"sourceRepos": [a.repo_url], "signatureKeys": [{"keyID": k} | some k in a.release_key_ids]},
}

good_app := {
	"apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
	"metadata": {"name": a.application, "namespace": "argocd"},
	"spec": {
		"project": a.project,
		"source": {"repoURL": a.repo_url, "targetRevision": a.target_revision, "path": a.path},
		"destination": {"server": "https://kubernetes.default.svc", "namespace": a.destination_namespace},
	},
}

test_canonical_project_passes if {
	count(deny) == 0 with input as good_project
}

test_canonical_app_passes if {
	count(deny) == 0 with input as good_app
}

test_project_key_id_lowercase_passes if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/signatureKeys/0/keyID", "value": lower(a.release_key_ids[0])}])
	count(deny) == 0 with input as inp
}

# PR #11: AppProject sem signatureKeys
test_pr11_project_without_signature_keys_denied if {
	inp := json.remove(good_project, ["spec/signatureKeys"])
	denied_with(inp, "signatureKeys []")
}

test_project_empty_signature_keys_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/signatureKeys", "value": []}])
	denied_with(inp, "signatureKeys []")
}

test_project_extra_key_denied if {
	inp := json.patch(good_project, [{"op": "add", "path": "/spec/signatureKeys/-", "value": {"keyID": "0123456789ABCDEF"}}])
	denied_with(inp, "0123456789ABCDEF")
}

test_project_other_key_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/spec/signatureKeys/0/keyID", "value": "0123456789ABCDEF"}])
	denied_with(inp, "precisa ser exatamente")
}

test_project_renamed_denied if {
	inp := json.patch(good_project, [{"op": "replace", "path": "/metadata/name", "value": "default"}])
	denied_with(inp, "AppProject/default: nome diferente")
}

test_app_target_revision_main_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/spec/source/targetRevision", "value": "main"}])
	denied_with(inp, "spec.source.targetRevision = \"main\"")
}

test_app_target_revision_missing_denied if {
	inp := json.remove(good_app, ["spec/source/targetRevision"])
	denied_with(inp, "spec.source.targetRevision = \"<ausente>\"")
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
	denied_with(inp, "spec.sources")
}

test_app_renamed_denied if {
	inp := json.patch(good_app, [{"op": "replace", "path": "/metadata/name", "value": "web2"}])
	denied_with(inp, "Application/web2: nome diferente")
}
