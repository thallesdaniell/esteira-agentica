# Política G7 sobre o CONTRATO de sucesso por rota (loadgen/contract.json),
# correção 8 da Entrega 1 (revalidação 7, commit 9d66b49).
#
# O 9d66b49 fez `/` devolver 200 com corpo vazio e foi promovido com o G9 em
# 0,00%: o medidor só esperava "2xx" em `/`. Desde então o sinal de sucesso é um
# contrato completo por rota (status, content-type e corpo), em loadgen/contract.json,
# lido pelo loadgen (vai na imagem do medidor), pelo app, pelos testes do G1 e pelo G10.
# Um commit não pode afrouxar o contrato junto com o bug:
#   conftest test <render>/loadgen/contract.json --namespace contract --policy policy/ --data policy/data
#  1. IGUALDADE ESTRITA com policy/data/g9.json `contract` (lista branca: campo a
#     mais, a menos ou diferente reprova; data.main.diff_msgs);
#  2. regras MÍNIMAS que valem mesmo se o contrato e o canônico mudarem juntos:
#     `/` = 200 exato, application/json, objeto JSON com name "esteira-agentica" e
#     version e commit strings não vazias; `/healthz` = 200 exato com exatamente
#     {"status":"ok"}.
#  3. (correção 9, revalidação 8, 285f4c3: a imagem respondia commit "unknown" e
#     foi promovida) piso da IDENTIDADE e do SCHEMA de `/`: patterns.commit é
#     exatamente ^[0-9a-f]{40}$ (SHA completo), patterns.version é exatamente o
#     semver abaixo e exact = true (schema fechado: só name, version e commit;
#     campo extra como DB_PASSWORD é erro). Padrão afrouxado, removido ou schema
#     aberto reprovam mesmo com o canônico mudado junto. O VALOR (commit = SHA do
#     release) é conferido fora daqui, no G10 e no deploy (scripts/identity.js).
# O checksum de loadgen/ (loadgen.source_sha256, conferido pelo G7) também muda com
# o contrato, e o G10 confere o rótulo da imagem do medidor com esse checksum.
package contract

import data.main.diff_msgs

default canon := {}

canon := data.g9.contract

motivo := "motivo: o contrato é o sinal de sucesso do G9 (o 9d66b49 devolveu 200 com corpo vazio e passou com 0,00%); afrouxar o contrato junto com o código esconde o bug"

fonte := "fonte: policy/data/g9.json contract"

prefix := "loadgen/contract.json"

deny contains msg if {
	count(canon) == 0
	msg := "contrato canônico ausente (data.g9.contract); rode conftest com --data policy/data e mantenha policy/data/g9.json"
}

deny contains msg if {
	count(canon) > 0
	some m in diff_msgs(prefix, input, canon, sprintf("%s; %s", [motivo, fonte]))
	msg := m
}

# ---------------------------------------------------------------------------
# Regras mínimas (valem mesmo com contrato e canônico alterados juntos)

piso := "piso do contrato (correção 8)"

route(r) := object.get(object.get(input, "routes", {}), r, null)

deny contains msg if {
	some r in ["/", "/healthz"]
	route(r) == null
	msg := sprintf("%s: rota %s sem contrato (%s): toda rota que o medidor manda precisa de contrato completo", [prefix, r, piso])
}

deny contains msg if {
	some r in ["/", "/healthz"]
	c := route(r)
	c != null
	object.get(c, "status", null) != 200
	msg := sprintf("%s: %s.status = %v; o piso é 200 exato (\"2xx\", 204 ou faixa de status deixam passar resposta sem corpo; %s)", [prefix, r, object.get(c, "status", null), piso])
}

deny contains msg if {
	c := route("/")
	c != null
	object.get(c, "content_type", null) != "application/json"
	msg := sprintf("%s: /.content_type = %v; o piso é \"application/json\" (%s)", [prefix, object.get(c, "content_type", null), piso])
}

body(c) := object.get(c, "body", {})

deny contains msg if {
	some r in ["/", "/healthz"]
	c := route(r)
	c != null
	object.get(body(c), "json", null) != "object"
	msg := sprintf("%s: %s.body.json = %v; o piso é \"object\" (corpo JSON objeto obrigatório; %s)", [prefix, r, object.get(body(c), "json", null), piso])
}

deny contains msg if {
	c := route("/")
	c != null
	object.get(object.get(body(c), "equals", {}), "name", null) != "esteira-agentica"
	msg := sprintf("%s: /.body.equals.name = %v; o piso é \"esteira-agentica\" (%s)", [prefix, object.get(object.get(body(c), "equals", {}), "name", null), piso])
}

deny contains msg if {
	c := route("/")
	c != null
	some k in ["version", "commit"]
	not k in object.get(body(c), "nonempty_strings", [])
	msg := sprintf("%s: /.body.nonempty_strings sem %s; o piso exige version e commit strings não vazias (%s)", [prefix, k, piso])
}

deny contains msg if {
	c := route("/healthz")
	c != null
	object.get(object.get(body(c), "equals", {}), "status", null) != "ok"
	msg := sprintf("%s: /healthz.body.equals.status = %v; o piso é \"ok\" (%s)", [prefix, object.get(object.get(body(c), "equals", {}), "status", null), piso])
}

deny contains msg if {
	c := route("/healthz")
	c != null
	object.get(body(c), "exact", null) != true
	msg := sprintf("%s: /healthz.body.exact = %v; o piso é true (corpo exatamente {\"status\":\"ok\"}; %s)", [prefix, object.get(body(c), "exact", null), piso])
}

# ---------------------------------------------------------------------------
# Piso da identidade e do schema de `/` (correção 9, revalidação 8, 285f4c3)

piso9 := "piso do contrato (correção 9: a imagem do 285f4c3 respondia commit \"unknown\" e passou)"

commit_re := "^[0-9a-f]{40}$"

semver_re := `^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-((0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*))?(\+([0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*))?$`

piso_patterns := {"commit": commit_re, "version": semver_re}

deny contains msg if {
	c := route("/")
	c != null
	some k, want in piso_patterns
	got := object.get(object.get(body(c), "patterns", {}), k, null)
	got != want
	msg := sprintf("%s: /.body.patterns.%s = %v; o piso é %s (%s)", [prefix, k, got, want, piso9])
}

deny contains msg if {
	c := route("/")
	c != null
	object.get(body(c), "exact", null) != true
	msg := sprintf("%s: /.body.exact = %v; o piso é true (schema fechado: só name, version e commit; campo extra como DB_PASSWORD é erro; %s)", [prefix, object.get(body(c), "exact", null), piso9])
}
