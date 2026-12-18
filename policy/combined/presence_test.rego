package presence

doc(kind, name) := {"kind": kind, "metadata": {"name": name}}

all_present := [
	{"path": "deploy/analysis-template.yaml", "contents": doc("AnalysisTemplate", data.g9.analysis_template.name)},
	{"path": "deploy/rollout.yaml", "contents": doc("Rollout", data.g9.rollout.name)},
	{"path": "deploy/services.yaml", "contents": [doc("Service", "web"), doc("Service", "web-canary")]},
	{"path": "argocd/project.yaml", "contents": doc("AppProject", data.argocd.project)},
	{"path": "argocd/application.yaml", "contents": doc("Application", data.argocd.application)},
]

test_all_present_passes if {
	count(deny) == 0 with input as all_present
}

test_multi_document_file_counts if {
	inp := [{"path": "all.yaml", "contents": [f.contents | some f in all_present; is_object(f.contents)]}]
	count(deny) == 0 with input as inp
}

test_analysis_template_deleted_denied if {
	inp := [f | some f in all_present; f.path != "deploy/analysis-template.yaml"]
	some msg in deny with input as inp
	contains(msg, "AnalysisTemplate/canary-health: encontrado(s) 0")
}

test_analysis_template_duplicated_denied if {
	inp := array.concat(all_present, [{"path": "deploy/outro.yaml", "contents": doc("AnalysisTemplate", data.g9.analysis_template.name)}])
	some msg in deny with input as inp
	contains(msg, "encontrado(s) 2")
}

test_project_deleted_denied if {
	inp := [f | some f in all_present; f.path != "argocd/project.yaml"]
	some msg in deny with input as inp
	contains(msg, "AppProject/sandbox")
}

test_application_deleted_denied if {
	inp := [f | some f in all_present; f.path != "argocd/application.yaml"]
	some msg in deny with input as inp
	contains(msg, "Application/web")
}

test_rollout_deleted_denied if {
	inp := [f | some f in all_present; f.path != "deploy/rollout.yaml"]
	some msg in deny with input as inp
	contains(msg, "Rollout/web")
}

test_missing_data_denied if {
	some msg in deny with input as all_present with data.g9 as null with data.argocd as {"project": "sandbox", "application": "web"}
	contains(msg, "dados canônicos ausentes")
}
