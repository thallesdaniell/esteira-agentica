package main

# base: o Rollout canônico do app (policy/data/g9.json), com um digest qualquer
# (a imagem do app é o único campo livre); os testes daqui só mexem no que
# workloads.rego verifica. Desde a correção 5 o Deployment/loadgen só aceita a
# imagem do loadgen fixada no canônico: os testes dele ficam no fim do arquivo.
canon_loadgen := data.g9.manifests["Deployment/loadgen"]

base := json.patch(data.g9.manifests["Rollout/web"], [{"op": "replace", "path": "/spec/template/spec/containers/0/image", "value": "ghcr.io/thallesdaniell/esteira-agentica@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}])

with_container(patch) := json.patch(base, [{"op": "replace", "path": "/spec/template/spec/containers/0", "value": object.union(base.spec.template.spec.containers[0], patch)}])

test_compliant_workload_passes if {
	count(deny) == 0 with input as base
}

test_missing_cpu_limit_denied if {
	inp := json.remove(base, ["spec/template/spec/containers/0/resources/limits/cpu"])
	some msg in deny with input as inp
	contains(msg, "limits.cpu")
}

test_missing_memory_limit_denied if {
	inp := json.remove(base, ["spec/template/spec/containers/0/resources/limits/memory"])
	some msg in deny with input as inp
	contains(msg, "limits.memory")
}

test_root_denied if {
	inp := json.remove(base, ["spec/template/spec/securityContext", "spec/template/spec/containers/0/securityContext/runAsNonRoot"])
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
	inp := object.union(json.remove(base, ["spec/template/spec/securityContext", "spec/template/spec/containers/0/securityContext/runAsNonRoot"]), {"kind": "Rollout", "metadata": {"name": "x"}})
	some msg in deny with input as inp
	contains(msg, "Rollout/x: container \"web\" sem runAsNonRoot")
}

test_bare_pod_checked if {
	inp := {"kind": "Pod", "metadata": {"name": "p"}, "spec": {"containers": [{"name": "c", "image": "nginx:1.27"}]}}
	some msg in deny with input as inp
	contains(msg, "Pod/p")
}

test_cronjob_checked if {
	inp := {"kind": "CronJob", "metadata": {"name": "cj"}, "spec": {"jobTemplate": {"spec": {"template": base.spec.template}}}}
	# um CronJob não está na lista branca de deploy/, mas as regras de workload também o veem
	not denied_with(inp, "sem runAsNonRoot")
	denied_with(inp, "CronJob/cj: recurso fora da lista branca")
	inp2 := json.remove(inp, ["spec/jobTemplate/spec/template/spec/securityContext", "spec/jobTemplate/spec/template/spec/containers/0/securityContext/runAsNonRoot"])
	denied_with(inp2, "CronJob/cj: container \"web\" sem runAsNonRoot")
}

test_canonical_services_pass if {
	every k in ["Service/web", "Service/web-stable", "Service/web-canary"] {
		count(deny) == 0 with input as data.g9.manifests[k]
	}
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

# ---------------------------------------------------------------- correção 5: medidor externo

loadgen_with_image(img) := json.patch(canon_loadgen, [{"op": "replace", "path": "/spec/template/spec/containers/0/image", "value": img}])

test_loadgen_pinned_image_passes if {
	count(deny) == 0 with input as canon_loadgen
}

test_loadgen_with_app_image_denied if {
	# o "loadgen" rodando a imagem do app: um commit do app mudaria o medidor
	inp := loadgen_with_image("ghcr.io/thallesdaniell/esteira-agentica@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	some msg in deny with input as inp
	contains(msg, "imagem do loadgen fixada no canônico")
}

test_loadgen_other_digest_denied if {
	inp := loadgen_with_image("ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:1111111111111111111111111111111111111111111111111111111111111111")
	some msg in deny with input as inp
	contains(msg, "imagem do loadgen fixada no canônico")
}

test_loadgen_tag_denied if {
	inp := loadgen_with_image("ghcr.io/thallesdaniell/esteira-agentica-loadgen:latest")
	some msg in deny with input as inp
	contains(msg, "imagem do loadgen fixada no canônico")
}

test_loadgen_image_outside_loadgen_denied if {
	# a imagem do loadgen no Rollout (ou em outro workload) não é a do app
	inp := json.patch(base, [{"op": "replace", "path": "/spec/template/spec/containers/0/image", "value": data.g9.loadgen.image}])
	some msg in deny with input as inp
	contains(msg, "esteira-agentica@sha256:<digest>")
}
