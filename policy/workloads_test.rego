package main

base := {
	"kind": "Deployment",
	"metadata": {"name": "x"},
	"spec": {"template": {"spec": {
		"securityContext": {"runAsNonRoot": true},
		"containers": [{
			"name": "c",
			"image": "ghcr.io/thallesdaniell/esteira-agentica@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			"resources": {"limits": {"cpu": "100m", "memory": "64Mi"}},
		}],
	}}},
}

with_container(patch) := object.union(base, {"spec": {"template": {"spec": {
	"securityContext": {"runAsNonRoot": true},
	"containers": [object.union(base.spec.template.spec.containers[0], patch)],
}}}})

test_compliant_workload_passes if {
	count(deny) == 0 with input as base
}

test_missing_cpu_limit_denied if {
	c := json.remove(base.spec.template.spec.containers[0], ["resources/limits/cpu"])
	inp := object.union(base, {"spec": {"template": {"spec": {"containers": [c]}}}})
	some msg in deny with input as inp
	contains(msg, "limits.cpu")
}

test_missing_memory_limit_denied if {
	c := json.remove(base.spec.template.spec.containers[0], ["resources/limits/memory"])
	inp := object.union(base, {"spec": {"template": {"spec": {"containers": [c]}}}})
	some msg in deny with input as inp
	contains(msg, "limits.memory")
}

test_root_denied if {
	inp := json.remove(base, ["spec/template/spec/securityContext"])
	some msg in deny with input as inp
	contains(msg, "runAsNonRoot")
}

test_container_override_to_root_denied if {
	inp := with_container({"securityContext": {"runAsNonRoot": false}})
	some msg in deny with input as inp
	contains(msg, "runAsNonRoot")
}

test_latest_denied if {
	inp := with_container({"image": "ghcr.io/thallesdaniell/esteira-agentica:latest"})
	some msg in deny with input as inp
	contains(msg, "@sha256")
}

test_sha_tag_denied if {
	inp := with_container({"image": "ghcr.io/thallesdaniell/esteira-agentica:0123456789abcdef0123456789abcdef01234567"})
	some msg in deny with input as inp
	contains(msg, "@sha256")
}

test_tag_plus_digest_denied if {
	inp := with_container({"image": "ghcr.io/thallesdaniell/esteira-agentica:v1@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"})
	some msg in deny with input as inp
	contains(msg, "@sha256")
}

test_other_repo_by_digest_denied if {
	inp := with_container({"image": "curlimages/curl@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"})
	some msg in deny with input as inp
	contains(msg, "curlimages/curl")
}

test_short_digest_denied if {
	inp := with_container({"image": "ghcr.io/thallesdaniell/esteira-agentica@sha256:0123"})
	some msg in deny with input as inp
	contains(msg, "@sha256")
}

test_app_digest_allowed if {
	count(deny) == 0 with input as base
}

test_init_container_checked if {
	inp := object.union(base, {"spec": {"template": {"spec": {"initContainers": [{
		"name": "init",
		"image": "busybox:1.36",
		"securityContext": {"runAsNonRoot": true},
		"resources": {"limits": {"cpu": "10m", "memory": "8Mi"}},
	}]}}}})
	some msg in deny with input as inp
	contains(msg, "busybox")
}

test_rollout_is_checked if {
	inp := object.union(json.remove(base, ["spec/template/spec/securityContext"]), {"kind": "Rollout"})
	some msg in deny with input as inp
	contains(msg, "Rollout/x")
}

test_bare_pod_checked if {
	inp := {"kind": "Pod", "metadata": {"name": "p"}, "spec": {"containers": [{"name": "c", "image": "nginx:1.27"}]}}
	some msg in deny with input as inp
	contains(msg, "Pod/p")
}

test_cronjob_checked if {
	inp := {"kind": "CronJob", "metadata": {"name": "cj"}, "spec": {"jobTemplate": {"spec": {"template": base.spec.template}}}}
	count(deny) == 0 with input as inp
	inp2 := json.remove(inp, ["spec/jobTemplate/spec/template/spec/securityContext"])
	some msg in deny with input as inp2
	contains(msg, "CronJob/cj")
}

test_services_ignored if {
	count(deny) == 0 with input as {"kind": "Service", "metadata": {"name": "s"}, "spec": {}}
}

# falha fechada: sem --data policy/data, qualquer documento reprova
test_missing_canonical_data_denied if {
	some msg in deny with input as base with data.g9 as null
	contains(msg, "dados canônicos do G9 ausentes")
}

test_missing_argocd_data_denied if {
	some msg in deny with input as base with data.argocd as null
	contains(msg, "dados canônicos de argocd/ ausentes")
}
