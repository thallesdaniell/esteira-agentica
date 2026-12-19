# Testes da lista branca de NOMES (G7 sobre a árvore do git).
# Entrada = saída de `git ls-tree -r <commit> -- deploy argocd cluster`
# (scripts/lib/render.js grava em tree.json). Cada variação de ataque do QA
# (deploy/Kustomization da revalidação 3, release 50448944282, incidente
# 50450203619) e as variações próximas precisam REPROVAR com o caminho na mensagem.
package tree

entry(p) := {"mode": "100644", "type": "blob", "path": p}

canonical_entries := [entry(sprintf("%s/%s", [dir, f])) | some dir, files in wl; some f in files]

tree_with(extra) := {"commit": "test", "entries": array.concat(canonical_entries, extra)}

tree_without(p) := {"commit": "test", "entries": [e | some e in canonical_entries; e.path != p]}

denied_with(inp, fragment) if {
	some msg in deny with input as inp
	contains(msg, fragment)
}

test_canonical_tree_passes if {
	count(deny) == 0 with input as tree_with([])
}

test_whitelist_is_the_four_deploy_manifests if {
	wl.deploy == ["analysis-template.yaml", "loadgen.yaml", "rollout.yaml", "services.yaml"]
}

# revalidação 3 do QA: deploy/Kustomization (sem extensão) com patch que neutraliza o G9
test_qa_kustomization_without_extension_denied if {
	denied_with(tree_with([entry("deploy/Kustomization")]), "deploy/Kustomization")
}

test_kustomization_yaml_denied if {
	denied_with(tree_with([entry("deploy/kustomization.yaml")]), "deploy/kustomization.yaml")
}

test_kustomization_yml_denied if {
	denied_with(tree_with([entry("deploy/kustomization.yml")]), "deploy/kustomization.yml")
}

test_helm_chart_and_values_denied if {
	inp := tree_with([entry("deploy/Chart.yaml"), entry("deploy/values.yaml")])
	denied_with(inp, "deploy/Chart.yaml")
	denied_with(inp, "deploy/values.yaml")
}

test_hidden_file_denied if {
	denied_with(tree_with([entry("deploy/.patch.yaml")]), "deploy/.patch.yaml")
}

test_subdirectory_denied if {
	denied_with(tree_with([entry("deploy/overlays/patch.yaml")]), "deploy/overlays/patch.yaml")
}

test_json_and_jsonnet_denied if {
	inp := tree_with([entry("deploy/extra.json"), entry("deploy/extra.jsonnet")])
	denied_with(inp, "deploy/extra.json")
	denied_with(inp, "deploy/extra.jsonnet")
}

test_extra_file_in_argocd_denied if {
	denied_with(tree_with([entry("argocd/kustomization.yaml")]), "argocd/kustomization.yaml")
}

test_extra_file_in_cluster_denied if {
	denied_with(tree_with([entry("cluster/values-extra.yaml")]), "cluster/values-extra.yaml")
}

test_missing_whitelisted_file_denied if {
	denied_with(tree_without("deploy/services.yaml"), "deploy/services.yaml")
}

test_symlink_denied if {
	inp := {"commit": "test", "entries": array.concat(
		[e | some e in canonical_entries; e.path != "deploy/rollout.yaml"],
		[{"mode": "120000", "type": "blob", "path": "deploy/rollout.yaml"}],
	)}
	denied_with(inp, "deploy/rollout.yaml")
}

test_submodule_denied if {
	denied_with(tree_with([{"mode": "160000", "type": "commit", "path": "deploy/vendor"}]), "deploy/vendor")
}

test_empty_tree_fails_closed if {
	count(deny) > 0 with input as {"commit": "test", "entries": []}
}
