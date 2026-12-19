# Igualdade estrita (LISTA BRANCA) entre um documento e o seu canônico.
#
# A revalidação 2 do QA (PR #15 e os pushes 39a5298/0fb2abd) mostrou o furo de
# uma política que confere uma lista de campos (lista negra): failureCondition,
# inconclusiveLimit, consecutiveErrorLimit, address do Prometheus, anotação de
# scrape e uma pausa de 1000h ficaram de fora e neutralizaram o G9. Aqui não
# existe "campo não verificado": diffs(got, want) percorre os DOIS objetos
# (walk) e devolve todo caminho que falta, sobra ou tem outro valor.
#
# Normalização do YAML (o que NÃO conta como diferença):
#   - ordem de chaves (objetos são comparados como objetos);
#   - tipo escalar: 3 e "3" (intstr), true e "true" têm a mesma forma textual;
#   - espaços e quebras de linha numa chave "query" (consulta Prometheus em bloco |).
# Tudo o mais conta: campo a mais em qualquer nível, item a mais ou a menos numa
# lista, valor diferente. Usado por deploy_integrity.rego, argocd.rego e
# policy/cluster/cluster.rego.
package main

# sentinela: valor que não existe em nenhum YAML
ausente := {"__ausente__": "__g7__"}

is_coll(x) if is_object(x)

is_coll(x) if is_array(x)

same_kind(a, b) if {
	is_object(a)
	is_object(b)
}

same_kind(a, b) if {
	is_array(a)
	is_array(b)
}

# espaços e quebras de linha não mudam a consulta
norm(s) := concat(" ", [w | some w in split(replace(replace(s, "\n", " "), "\t", " "), " "); w != ""])

last(p) := p[count(p) - 1]

parent(p) := array.slice(p, 0, count(p) - 1)

same(_, a, b) if a == b

same(_, a, b) if {
	not is_coll(a)
	not is_coll(b)
	a != null
	b != null
	sprintf("%v", [a]) == sprintf("%v", [b])
}

same(p, a, b) if {
	count(p) > 0
	last(p) == "query"
	is_string(a)
	is_string(b)
	norm(a) == norm(b)
}

show(v) := "<ausente>" if v == ausente

# json.marshal escapa <, > e & (\u003c...); a mensagem mostra o texto como está no YAML
else := replace(replace(replace(json.marshal(v), "\\u003c", "<"), "\\u003e", ">"), "\\u0026", "&")

# um segmento do caminho: .campo, ["chave.com/ponto"] ou [i](nome) para itens de lista com name
seg(docs, p, i) := sprintf("[%d](%s)", [p[i], n]) if {
	is_number(p[i])
	ns := [x | some d in docs; x := object.get(d, array.concat(array.slice(p, 0, i + 1), ["name"]), ""); is_string(x); x != ""]
	n := ns[0]
} else := sprintf("[%d]", [p[i]]) if {
	is_number(p[i])
} else := sprintf("[%q]", [p[i]]) if {
	regex.match(`[./]`, p[i])
} else := sprintf(".%s", [p[i]])

path_str(docs, p) := "<documento>" if count(p) == 0

else := trim_prefix(concat("", [seg(docs, p, i) | some i in numbers.range(0, count(p) - 1)]), ".")

# ---------------------------------------------------------------- diffs

# ausente ou diferente: percorre o canônico
diffs(got, want) := {d |
	walk(want, [p, w])
	g := object.get(got, p, ausente)
	diff_at(got, p, g, w)
	missing_is_top(got, want, p, g)
	d := {"path": path_str([want, got], p), "got": show(g), "want": show(w), "kind": diff_kind(g)}
} | {d |
	# campo ou item a mais: percorre o candidato (só o mais alto da subárvore extra)
	walk(got, [p, g])
	count(p) > 0
	object.get(want, p, ausente) == ausente
	parents_match(got, want, p)
	d := {"path": path_str([got, want], p), "got": show(g), "want": "<ausente>", "kind": "extra"}
} | {d |
	# lista com outro tamanho (passo, métrica ou item inserido/removido): uma linha de resumo
	walk(want, [p, w])
	is_array(w)
	g := object.get(got, p, ausente)
	is_array(g)
	count(g) != count(w)
	d := {"path": path_str([want, got], p), "got": sprintf("%d item(ns)", [count(g)]), "want": sprintf("%d item(ns)", [count(w)]), "kind": "tamanho"}
}

missing_is_top(_, _, _, g) if g != ausente

missing_is_top(got, want, p, g) if {
	g == ausente
	parents_match(got, want, p)
}

diff_kind(g) := "ausente" if g == ausente

else := "valor"

# falta no candidato (só o mais alto: o pai existe nos dois e é do mesmo tipo)
diff_at(got, p, g, _) if {
	g == ausente
	count(p) > 0
}

# valor diferente (escalar diferente ou tipos diferentes)
diff_at(_, p, g, w) if {
	g != ausente
	not same_kind(g, w)
	not same(p, g, w)
}

# o pai de p existe nos dois lados e é do mesmo tipo de coleção: a diferença é
# deste nível (se o pai já diverge, ele é que aparece no relatório)
parents_match(got, want, p) if {
	gp := object.get(got, parent(p), ausente)
	wp := object.get(want, parent(p), ausente)
	gp != ausente
	wp != ausente
	same_kind(gp, wp)
}

diff_msgs(prefix, got, want, why) := {msg |
	some d in diffs(got, want)
	msg := diff_msg(prefix, d, why)
}

diff_msg(prefix, d, why) := sprintf("%s: %s: campo fora da lista branca (valor %s; o canônico não tem esse campo) (%s)", [prefix, d.path, d.got, why]) if d.kind == "extra"

else := sprintf("%s: %s ausente; o canônico exige %s (%s)", [prefix, d.path, d.want, why]) if d.kind == "ausente"

else := sprintf("%s: %s com %s; o canônico tem %s (item inserido ou removido; as linhas seguintes mostram cada posição) (%s)", [prefix, d.path, d.got, d.want, why]) if d.kind == "tamanho"

else := sprintf("%s: %s = %s; o canônico é %s (%s)", [prefix, d.path, d.got, d.want, why])
