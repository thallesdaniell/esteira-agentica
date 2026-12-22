# Testes da política do Dockerfile (correção 10, revalidação 9, 70c85c6). conftest verify.
package dockerfile

import rego.v1

canon := {"env": {"NODE_ENV": "production", "PORT": "8080", "GIT_SHA": "${GIT_SHA}"}, "build_args": ["GIT_SHA"], "base_env": ["PATH"]}

i(cmd, stage, value) := {"Cmd": cmd, "Flags": [], "JSON": false, "Stage": stage, "SubCmd": "", "Value": value}

df(arg, env, extra) := [array.concat(
	array.concat([i("from", 0, ["node:22-alpine", "AS", "deps"]), i("from", 1, ["alpine:3.23"])], arg),
	array.concat([i("env", 1, env)], extra),
)]

good_env := ["NODE_ENV", "production", "=", "PORT", "8080", "=", "GIT_SHA", "${GIT_SHA}", "="]

good_arg := [i("arg", 1, ["GIT_SHA"])]

pick(n, y, k, v) := v if {
	n > 0
	good_env[n - 1] == k
} else := y

replace_env(k, v) := [pick(n, y, k, v) | some n, y in good_env]

test_dockerfile_canonico_passa if {
	count(deny) == 0 with input as df(good_arg, good_env, []) with data.image as canon
}

test_70c85c6_node_env_development_reprova if {
	some m in deny with input as df(good_arg, replace_env("NODE_ENV", "development"), []) with data.image as canon
	contains(m, "NODE_ENV = \"development\"")
}

test_git_sha_literal_reprova if {
	some m in deny with input as df(good_arg, replace_env("GIT_SHA", "0123456789abcdef0123456789abcdef01234567"), []) with data.image as canon
	contains(m, "ENV GIT_SHA")
}

test_arg_com_default_reprova if {
	some m in deny with input as df([i("arg", 1, ["GIT_SHA=unknown"])], good_env, []) with data.image as canon
	contains(m, "com default")
}

test_285f4c3_arg_no_estagio_deps_reprova if {
	some m in deny with input as df([i("arg", 0, ["GIT_SHA"])], good_env, []) with data.image as canon
	contains(m, "ARG GIT_SHA fora do estágio final")
}

test_env_extra_reprova if {
	some m in deny with input as df(good_arg, good_env, [i("env", 1, ["NODE_OPTIONS", "--inspect", "="])]) with data.image as canon
	contains(m, "ENV NODE_OPTIONS fora da lista branca")
}

test_env_repetido_reprova if {
	some m in deny with input as df(good_arg, good_env, [i("env", 1, ["NODE_ENV", "production", "="])]) with data.image as canon
	contains(m, "mais de uma vez")
}

test_env_ausente_reprova if {
	some m in deny with input as df(good_arg, ["NODE_ENV", "production", "=", "PORT", "8080", "="], []) with data.image as canon
	contains(m, "ENV GIT_SHA ausente")
}

test_arg_extra_reprova if {
	some m in deny with input as df(array.concat(good_arg, [i("arg", 1, ["NODE_ENV"])]), good_env, []) with data.image as canon
	contains(m, "ARG NODE_ENV fora da lista branca")
}

test_arg_depois_do_env_reprova if {
	some m in deny with input as df([], good_env, good_arg) with data.image as canon
	contains(m, "depois do ENV")
}

# piso: afrouxar o canônico JUNTO com o Dockerfile também reprova
test_canonico_afrouxado_junto_reprova if {
	loose := object.union(canon, {"env": {"NODE_ENV": "development", "PORT": "8080", "GIT_SHA": "${GIT_SHA}"}})
	some m in deny with input as df(good_arg, replace_env("NODE_ENV", "development"), []) with data.image as loose
	contains(m, "piso da correção 10")
}

test_contrato_ausente_reprova if {
	some m in deny with input as df(good_arg, good_env, []) with data.image as {}
	contains(m, "contrato da imagem ausente")
}
