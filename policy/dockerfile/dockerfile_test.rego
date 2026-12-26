# Testes da política do Dockerfile (correção 10, revalidação 9, 70c85c6). conftest verify.
package dockerfile

import rego.v1

canon_base := {"env": {"NODE_ENV": "production", "PORT": "8080", "GIT_SHA": "${GIT_SHA}"}, "build_args": ["GIT_SHA"], "base_env": ["PATH"], "config": {"Entrypoint": ["/usr/local/bin/node"], "Cmd": ["src/server.js"], "User": "10001:10001", "WorkingDir": "/app"}}

# correção 11: o canônico inclui o Dockerfile inteiro (igualdade estrita)
canon := object.union(canon_base, {"dockerfile": df(good_arg, good_env, [])[0]})

i(cmd, stage, value) := {"Cmd": cmd, "Flags": [], "JSON": false, "Stage": stage, "SubCmd": "", "Value": value}

x(cmd, stage, value) := {"Cmd": cmd, "Flags": [], "JSON": true, "Stage": stage, "SubCmd": "", "Value": value}

# estágio final: WORKDIR, USER, ENTRYPOINT e CMD do piso da correção 11
tail := [i("workdir", 1, ["/app"]), i("user", 1, ["10001:10001"]), x("entrypoint", 1, ["/usr/local/bin/node"]), x("cmd", 1, ["src/server.js"])]

df_tail(arg, env, extra, t) := [array.concat(
	array.concat([i("from", 0, ["node:22-alpine", "AS", "deps"]), i("from", 1, ["alpine:3.23"])], arg),
	array.concat(array.concat([i("env", 1, env)], extra), t),
)]

df(arg, env, extra) := df_tail(arg, env, extra, tail)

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

# ---- correção 11 (revalidação 10, v19b/634ab4c): Dockerfile = canônico, entrypoint fixo ----

with_cmd(c) := [array.concat([t | some t in tail; t.Cmd != "cmd"], [c])]

test_v19b_cmd_trocado_reprova if {
	bad := df_tail(good_arg, good_env, [], with_cmd(x("cmd", 1, ["-e", "require('http').createServer(require('./src/app').createApp({}).handler).listen(8080)"]))[0])
	some m in deny with input as bad with data.image as canon
	contains(m, "CMD no estágio final precisa ser exatamente")
	some m2 in deny with input as bad with data.image as canon
	contains(m2, "o canônico exige")
}

test_cmd_forma_shell_reprova if {
	bad := df_tail(good_arg, good_env, [], with_cmd(i("cmd", 1, ["node src/server.js"]))[0])
	some m in deny with input as bad with data.image as canon
	contains(m, "forma exec")
}

test_entrypoint_trocado_reprova if {
	t := [e | some e in tail; e.Cmd != "entrypoint"]
	bad := df_tail(good_arg, good_env, [], array.concat(t, [x("entrypoint", 1, ["/bin/sh", "-c"])]))
	some m in deny with input as bad with data.image as canon
	contains(m, "ENTRYPOINT no estágio final")
}

test_user_root_reprova if {
	t := [e | some e in tail; e.Cmd != "user"]
	bad := df_tail(good_arg, good_env, [], array.concat(t, [i("user", 1, ["0"])]))
	some m in deny with input as bad with data.image as canon
	contains(m, "USER no estágio final")
}

test_instrucao_extra_reprova if {
	bad := df(good_arg, good_env, [i("copy", 1, ["scripts", "./scripts"])])
	some m in deny with input as bad with data.image as canon
	contains(m, "instruções; o canônico tem")
}

test_run_alterado_reprova if {
	bad := df([i("run", 1, ["apk add curl"])], good_env, [])
	some m in deny with input as bad with data.image as canon
	contains(m, "o canônico exige")
}

test_comentario_livre_passa if {
	com := {"Cmd": "comment", "Flags": null, "JSON": false, "Stage": 1, "SubCmd": "", "Value": ["qualquer texto"]}
	count(deny) == 0 with input as df(good_arg, good_env, [com]) with data.image as canon
}

test_canonico_ausente_reprova if {
	some m in deny with input as df(good_arg, good_env, []) with data.image as canon_base
	contains(m, "Dockerfile canônico ausente")
}

# piso: trocar o CMD no Dockerfile E no canônico juntos também reprova
test_cmd_trocado_com_canonico_junto_reprova if {
	bad := df_tail(good_arg, good_env, [], with_cmd(x("cmd", 1, ["src/handler.js"]))[0])
	loose := object.union(canon, {"dockerfile": bad[0], "config": object.union(canon.config, {"Cmd": ["src/handler.js"]})})
	some m in deny with input as bad with data.image as loose
	contains(m, "piso da correção 11")
	some m2 in deny with input as bad with data.image as loose
	contains(m2, "config.Cmd precisa ser")
}
