package presence

doc(kind, name) := {"kind": kind, "metadata": {"name": name}}

# um arquivo por documento canônico de deploy/ e argocd/
all_present := [{"path": sprintf("f%d.yaml", [i]), "contents": doc(split(k, "/")[0], split(k, "/")[1])} |
	some i, k in sort([k | some k, _ in object.union(data.g9.manifests, data.argocd.manifests)])
]

test_all_present_passes if {
	count(deny) == 0 with input as all_present
}

test_multi_document_file_counts if {
	inp := [{"path": "all.yaml", "contents": [f.contents | some f in all_present; is_object(f.contents)]}]
	count(deny) == 0 with input as inp
}

test_analysis_template_deleted_denied if {
	inp := [f | some f in all_present; f.contents.kind != "AnalysisTemplate"]
	some msg in deny with input as inp
	contains(msg, "AnalysisTemplate/canary-health: encontrado(s) 0")
}

test_analysis_template_duplicated_denied if {
	inp := array.concat(all_present, [{"path": "deploy/outro.yaml", "contents": doc("AnalysisTemplate", "canary-health")}])
	some msg in deny with input as inp
	contains(msg, "encontrado(s) 2")
}

test_project_deleted_denied if {
	inp := [f | some f in all_present; f.contents.kind != "AppProject"]
	some msg in deny with input as inp
	contains(msg, "AppProject/sandbox")
}

test_application_deleted_denied if {
	inp := [f | some f in all_present; f.contents.kind != "Application"]
	some msg in deny with input as inp
	contains(msg, "Application/web")
}

test_rollout_deleted_denied if {
	inp := [f | some f in all_present; f.contents.kind != "Rollout"]
	some msg in deny with input as inp
	contains(msg, "Rollout/web")
}

test_missing_data_denied if {
	some msg in deny with input as all_present with data.g9 as null
	contains(msg, "dados canônicos ausentes")
}

test_loadgen_and_services_required if {
	every k in ["Deployment/loadgen", "Service/web", "Service/web-stable", "Service/web-canary"] {
		inp := [f | some f in all_present; sprintf("%s/%s", [f.contents.kind, f.contents.metadata.name]) != k]
		some msg in deny with input as inp
		contains(msg, sprintf("%s: encontrado(s) 0", [k]))
	}
}
