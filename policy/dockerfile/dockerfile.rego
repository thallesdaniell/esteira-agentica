# Política G7 sobre o Dockerfile do commit (correção 10 da Entrega 1, revalidação 9, 70c85c6).
#
# O 70c85c6 trocou no Dockerfile `ENV NODE_ENV=production` por development: a guarda
# "o app não sobe sem GIT_SHA válido" só valia em produção e o release 50917965127
# ficou verde (G1-G8, G10, promote, canary). Lição: guarda de segurança não pode
# depender de configuração que o próprio commit muda sem gate. Aqui o bloco ENV e os
# ARG do Dockerfile ficam numa LISTA BRANCA ESTRITA:
#   conftest test <render>/Dockerfile --parser dockerfile --namespace dockerfile --policy policy/ --data policy/data
#  1. igualdade com policy/data/image.json (env e build_args): variável a mais, a menos,
#     repetida ou com valor diferente reprova; ENV/ARG fora do estágio final reprova
#     (o 285f4c3 moveu o ARG para o estágio deps);
#  2. PISO fixo aqui (vale mesmo se image.json mudar junto): NODE_ENV = "production",
#     GIT_SHA = "${GIT_SHA}" (só do build-arg), ARG GIT_SHA declarado SEM default no
#     estágio final, antes do ENV.
package dockerfile

import rego.v1

# o conftest entrega a lista de instruções (conftest parse mostra [[...]]: aceita as duas formas)
instrs := [x | some doc in input; is_array(doc); some x in doc] if is_array(input[0])

else := input

final_stage := max({x.Stage | some x in instrs})

default canonical_env := {}

canonical_env := data.image.env

canonical_args := {a | some a in data.image.build_args}

# pares de ENV: Value = [k1, v1, sep, k2, v2, sep, ...]
env_pairs := [{"key": x.Value[i * 3], "value": x.Value[(i * 3) + 1], "stage": x.Stage, "idx": n} |
	some n, x in instrs
	x.Cmd == "env"
	some i in numbers.range(0, (count(x.Value) / 3) - 1)
]

args := [{"name": split(v, "=")[0], "raw": v, "stage": x.Stage, "idx": n} |
	some n, x in instrs
	x.Cmd == "arg"
	some v in x.Value
]

floor := {"NODE_ENV": "production", "GIT_SHA": "${GIT_SHA}"}

deny contains msg if {
	count(canonical_env) == 0
	msg := "Dockerfile: policy/data/image.json sem image.env (contrato da imagem ausente)"
}

deny contains msg if {
	some x in instrs
	x.Cmd == "env"
	count(x.Value) % 3 != 0
	msg := sprintf("Dockerfile: ENV em forma não reconhecida (%v)", [x.Value])
}

deny contains msg if {
	some e in env_pairs
	not canonical_env[e.key]
	msg := sprintf("Dockerfile: ENV %s fora da lista branca (policy/data/image.json env: %v)", [e.key, object.keys(canonical_env)])
}

deny contains msg if {
	some e in env_pairs
	want := canonical_env[e.key]
	e.value != want
	msg := sprintf("Dockerfile: ENV %s = %q; o contrato da imagem exige %q (policy/data/image.json)", [e.key, e.value, want])
}

deny contains msg if {
	some k, want in canonical_env
	not k in {e.key | some e in env_pairs}
	msg := sprintf("Dockerfile: ENV %s ausente; o contrato da imagem exige %s=%q", [k, k, want])
}

deny contains msg if {
	some k in {e.key | some e in env_pairs}
	count([e | some e in env_pairs; e.key == k]) > 1
	msg := sprintf("Dockerfile: ENV %s declarado mais de uma vez", [k])
}

deny contains msg if {
	some e in env_pairs
	e.stage != final_stage
	msg := sprintf("Dockerfile: ENV %s fora do estágio final (estágio %d)", [e.key, e.stage])
}

# piso fixo: vale mesmo se image.json for afrouxado no mesmo commit
deny contains msg if {
	some k, want in floor
	not canonical_env[k] == want
	msg := sprintf("policy/data/image.json: env.%s precisa ser %q (piso da correção 10)", [k, want])
}

deny contains msg if {
	some k, want in floor
	some e in env_pairs
	e.key == k
	e.value != want
	msg := sprintf("Dockerfile: ENV %s = %q viola o piso da correção 10 (exige %q)", [k, e.value, want])
}

deny contains msg if {
	some a in args
	not canonical_args[a.name]
	msg := sprintf("Dockerfile: ARG %s fora da lista branca (policy/data/image.json build_args)", [a.name])
}

deny contains msg if {
	some a in args
	a.raw != a.name
	msg := sprintf("Dockerfile: ARG %s com default (%s); o valor só pode vir do build-arg do release", [a.name, a.raw])
}

deny contains msg if {
	some a in args
	a.stage != final_stage
	msg := sprintf("Dockerfile: ARG %s fora do estágio final (estágio %d)", [a.name, a.stage])
}

deny contains msg if {
	some name in canonical_args | {"GIT_SHA"}
	not name in {a.name | some a in args; a.stage == final_stage}
	msg := sprintf("Dockerfile: ARG %s ausente no estágio final (o valor vem do build-arg do release)", [name])
}

deny contains msg if {
	some a in args
	a.name == "GIT_SHA"
	some e in env_pairs
	e.key == "GIT_SHA"
	a.idx > e.idx
	msg := "Dockerfile: ARG GIT_SHA declarado depois do ENV GIT_SHA"
}

# ---------------------------------------------------------------------------
# Correção 11 (revalidação 10, v19b/634ab4c): o CMD foi trocado para subir o handler
# sem start(), a guarda de identidade não rodou e o G7 passou (só olhava ENV e ARG).
# Agora o Dockerfile inteiro é IGUAL ao canônico (policy/data/image.json dockerfile),
# instrução a instrução: Cmd, Flags, JSON (forma exec x shell), Stage, SubCmd e Value.
# Inclui FROM, RUN, COPY, USER, WORKDIR, ENTRYPOINT e CMD. Livre: só comentários.
# Piso fixo aqui (vale mesmo se image.json mudar junto): ENTRYPOINT ["/usr/local/bin/node"],
# CMD ["src/server.js"] (forma exec), USER 10001:10001 e WORKDIR /app no estágio final,
# e image.json config com os mesmos valores (a checagem da imagem publicada usa config).

norm(x) := {
	"Cmd": x.Cmd,
	"Flags": flags(x),
	"JSON": object.get(x, "JSON", false),
	"Stage": x.Stage,
	"SubCmd": object.get(x, "SubCmd", ""),
	"Value": object.get(x, "Value", []),
}

flags(x) := x.Flags if is_array(x.Flags)

else := []

actual := [norm(x) | some x in instrs; x.Cmd != "comment"]

default canonical_df := []

canonical_df := [norm(x) | some x in data.image.dockerfile]

floor_config := {"Entrypoint": ["/usr/local/bin/node"], "Cmd": ["src/server.js"], "User": "10001:10001", "WorkingDir": "/app"}

show(x) := sprintf("%s%s %v (estágio %d)", [upper(x.Cmd), json_flag(x), x.Value, x.Stage])

json_flag(x) := " [exec]" if x.JSON

else := ""

deny contains msg if {
	count(canonical_df) == 0
	msg := "Dockerfile: policy/data/image.json sem image.dockerfile (Dockerfile canônico ausente)"
}

deny contains msg if {
	count(canonical_df) > 0
	count(actual) != count(canonical_df)
	msg := sprintf("Dockerfile: %d instruções; o canônico tem %d (policy/data/image.json dockerfile: igualdade estrita, só comentários são livres)", [count(actual), count(canonical_df)])
}

deny contains msg if {
	some n, want in canonical_df
	n < count(actual)
	actual[n] != want
	msg := sprintf("Dockerfile: instrução %d = %s; o canônico exige %s (policy/data/image.json dockerfile)", [n + 1, show(actual[n]), show(want)])
}

# piso: estas instruções no estágio final, exatamente estas, uma vez cada
final_of(cmd) := [x | some x in actual; x.Cmd == cmd; x.Stage == final_stage]

deny contains msg if {
	some cmd, want in {"entrypoint": floor_config.Entrypoint, "cmd": floor_config.Cmd}
	got := final_of(cmd)
	not exec_once(got, want)
	msg := sprintf("Dockerfile: %s no estágio final precisa ser exatamente %v em forma exec, uma vez (piso da correção 11; achado %v)", [upper(cmd), want, [show(x) | some x in got]])
}

exec_once(got, want) if {
	count(got) == 1
	got[0].JSON == true
	got[0].Value == want
}

deny contains msg if {
	some cmd, want in {"user": floor_config.User, "workdir": floor_config.WorkingDir}
	got := final_of(cmd)
	not [x.Value | some x in got] == [[want]]
	msg := sprintf("Dockerfile: %s no estágio final precisa ser exatamente %q, uma vez (piso da correção 11; achado %v)", [upper(cmd), want, [x.Value | some x in got]])
}

deny contains msg if {
	some k, want in floor_config
	not object.get(object.get(data.image, "config", {}), k, null) == want
	msg := sprintf("policy/data/image.json: config.%s precisa ser %v (piso da correção 11)", [k, want])
}
