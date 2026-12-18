# Política G7: todo workload em deploy/ precisa de limits de CPU e memória,
# runAsNonRoot e imagem ghcr.io/thallesdaniell/esteira-agentica referenciada
# por digest (sha256). Tag (inclusive latest) ou outro registry: reprovado.
package main

workload_kinds := {"Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Rollout", "Job"}

app_image_repo := "ghcr.io/thallesdaniell/esteira-agentica"

pod_spec := input.spec.template.spec if workload_kinds[input.kind]

pod_spec := input.spec if input.kind == "Pod"

pod_spec := input.spec.jobTemplate.spec.template.spec if input.kind == "CronJob"

containers contains c if {
	some c in pod_spec.containers
}

containers contains c if {
	some c in pod_spec.initContainers
}

deny contains msg if {
	some c in containers
	not c.resources.limits.cpu
	msg := sprintf("%s/%s: container %q sem resources.limits.cpu", [input.kind, input.metadata.name, c.name])
}

deny contains msg if {
	some c in containers
	not c.resources.limits.memory
	msg := sprintf("%s/%s: container %q sem resources.limits.memory", [input.kind, input.metadata.name, c.name])
}

non_root(c) if c.securityContext.runAsNonRoot == true

non_root(c) if {
	pod_spec.securityContext.runAsNonRoot == true
	not c.securityContext.runAsNonRoot == false
}

deny contains msg if {
	some c in containers
	not non_root(c)
	msg := sprintf("%s/%s: container %q sem runAsNonRoot: true", [input.kind, input.metadata.name, c.name])
}

# Desde a correção da Entrega 1: todo container de workload só pode usar a
# imagem do próprio app, referenciada por digest. Em deploy/ da main fica o
# digest placeholder (zeros); o job promote do release troca pelo digest que
# ele mesmo publicou depois de G1-G8, no branch env/sandbox.
digest_ref_pattern := `^ghcr\.io/thallesdaniell/esteira-agentica@sha256:[0-9a-f]{64}$`

deny contains msg if {
	some c in containers
	not regex.match(digest_ref_pattern, c.image)
	msg := sprintf("%s/%s: container %q precisa usar %s@sha256:<digest> (só o digest publicado pelo release é aceito): %s", [input.kind, input.metadata.name, c.name, app_image_repo, c.image])
}
