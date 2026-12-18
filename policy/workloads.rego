# Política G7: todo workload em deploy/ precisa de limits de CPU e memória,
# runAsNonRoot e imagem com tag explícita diferente de "latest".
# A imagem do próprio app precisa ter como tag o SHA completo do commit.
package main

workload_kinds := {"Deployment", "StatefulSet", "DaemonSet", "Rollout", "Job"}

app_image_repo := "ghcr.io/thallesdaniell/esteira-agentica"

pod_spec := input.spec.template.spec if workload_kinds[input.kind]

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

image_tag(image) := tag if {
	not contains(image, "@")
	parts := split(image, "/")
	last := parts[count(parts) - 1]
	contains(last, ":")
	tag := split(last, ":")[1]
}

deny contains msg if {
	some c in containers
	not contains(c.image, "@")
	not image_tag(c.image)
	msg := sprintf("%s/%s: container %q usa imagem sem tag (equivale a latest): %s", [input.kind, input.metadata.name, c.name, c.image])
}

deny contains msg if {
	some c in containers
	image_tag(c.image) == "latest"
	msg := sprintf("%s/%s: container %q usa a tag proibida latest: %s", [input.kind, input.metadata.name, c.name, c.image])
}

deny contains msg if {
	some c in containers
	startswith(c.image, concat("", [app_image_repo, ":"]))
	not regex.match(`^[0-9a-f]{40}$`, image_tag(c.image))
	msg := sprintf("%s/%s: imagem do app precisa ter tag = SHA completo do commit: %s", [input.kind, input.metadata.name, c.image])
}
