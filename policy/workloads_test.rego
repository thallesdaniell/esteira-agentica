package main

base := {
	"kind": "Deployment",
	"metadata": {"name": "x"},
	"spec": {"template": {"spec": {
		"securityContext": {"runAsNonRoot": true},
		"containers": [{
			"name": "c",
			"image": "repo/img:1.2.3",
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
	inp := with_container({"image": "repo/img:latest"})
	some msg in deny with input as inp
	contains(msg, "latest")
}

test_untagged_denied if {
	inp := with_container({"image": "repo/img"})
	some msg in deny with input as inp
	contains(msg, "sem tag")
}

test_registry_port_is_not_a_tag if {
	inp := with_container({"image": "localhost:5000/img"})
	some msg in deny with input as inp
	contains(msg, "sem tag")
}

test_digest_allowed if {
	inp := with_container({"image": "repo/img@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"})
	count(deny) == 0 with input as inp
}

test_app_image_requires_sha_tag if {
	inp := with_container({"image": "ghcr.io/thallesdaniell/esteira-agentica:v1"})
	some msg in deny with input as inp
	contains(msg, "SHA completo")
}

test_app_image_with_sha_allowed if {
	inp := with_container({"image": "ghcr.io/thallesdaniell/esteira-agentica:0123456789abcdef0123456789abcdef01234567"})
	count(deny) == 0 with input as inp
}

test_rollout_is_checked if {
	inp := object.union(json.remove(base, ["spec/template/spec/securityContext"]), {"kind": "Rollout"})
	some msg in deny with input as inp
	contains(msg, "Rollout/x")
}

test_services_ignored if {
	count(deny) == 0 with input as {"kind": "Service", "metadata": {"name": "s"}, "spec": {}}
}
