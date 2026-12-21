# Testes da política do contrato de sucesso (correção 8): igualdade estrita com o
# canônico e piso semântico que vale mesmo com contrato e canônico alterados juntos.
package contract

denied_with(inp, fragment) if {
	some msg in deny with input as inp
	contains(msg, fragment)
}

# contrato e canônico alterados JUNTOS: só o piso reprova
denied_with_both(c, fragment) if {
	some msg in deny with input as c with data.g9.contract as c
	contains(msg, fragment)
}

test_canonical_contract_passes if {
	count(deny) == 0 with input as data.g9.contract
}

test_missing_canonical_denied if {
	denied_with_both({}, "contrato canônico ausente")
}

# o 9d66b49: `/` volta a "qualquer 2xx" sem corpo
test_root_status_2xx_denied if {
	c := json.patch(data.g9.contract, [{"op": "replace", "path": "/routes/~1/status", "value": "2xx"}])
	denied_with(c, "loadgen/contract.json: routes[\"/\"].status = \"2xx\"")
	denied_with_both(c, "/.status = 2xx; o piso é 200 exato")
}

test_root_body_removed_denied if {
	c := json.patch(data.g9.contract, [{"op": "remove", "path": "/routes/~1/body"}])
	denied_with(c, "routes[\"/\"].body ausente")
	denied_with_both(c, "/.body.json = null")
	denied_with_both(c, "/.body.equals.name = null")
	denied_with_both(c, "/.body.nonempty_strings sem version")
}

test_root_content_type_removed_denied if {
	c := json.patch(data.g9.contract, [{"op": "remove", "path": "/routes/~1/content_type"}])
	denied_with(c, "routes[\"/\"].content_type ausente")
	denied_with_both(c, "/.content_type = null")
}

test_root_commit_not_required_denied if {
	c := json.patch(data.g9.contract, [{"op": "replace", "path": "/routes/~1/body/nonempty_strings", "value": ["version"]}])
	denied_with(c, "routes[\"/\"].body.nonempty_strings")
	denied_with_both(c, "/.body.nonempty_strings sem commit")
}

test_root_name_changed_denied if {
	c := json.patch(data.g9.contract, [{"op": "replace", "path": "/routes/~1/body/equals/name", "value": "x"}])
	denied_with_both(c, "/.body.equals.name = x;")
}

test_route_removed_denied if {
	c := json.patch(data.g9.contract, [{"op": "remove", "path": "/routes/~1healthz"}])
	denied_with(c, "routes[\"/healthz\"] ausente")
	denied_with_both(c, "rota /healthz sem contrato")
}

test_healthz_loosened_denied if {
	c := json.patch(data.g9.contract, [
		{"op": "replace", "path": "/routes/~1healthz/body/exact", "value": false},
		{"op": "replace", "path": "/routes/~1healthz/status", "value": 204},
		{"op": "replace", "path": "/routes/~1healthz/body/equals/status", "value": "degraded"},
	])
	denied_with_both(c, "/healthz.body.exact = false")
	denied_with_both(c, "/healthz.status = 204")
	denied_with_both(c, "/healthz.body.equals.status = degraded;")
}

test_extra_field_denied if {
	c := json.patch(data.g9.contract, [{"op": "add", "path": "/routes/~1/accept_any", "value": true}])
	denied_with(c, "routes[\"/\"].accept_any: campo fora da lista branca")
}

test_extra_route_allowed_only_with_canonical if {
	c := json.patch(data.g9.contract, [{"op": "add", "path": "/routes/~1novo", "value": {"status": 200}}])
	denied_with(c, "campo fora da lista branca")
	count(deny) == 0 with input as c with data.g9.contract as c
}

# correção 9 (285f4c3): padrões de identidade e schema fechado de `/`
test_root_commit_pattern_loosened_denied if {
	c := json.patch(data.g9.contract, [{"op": "replace", "path": "/routes/~1/body/patterns/commit", "value": ".+"}])
	denied_with(c, "routes[\"/\"].body.patterns.commit")
	denied_with_both(c, "/.body.patterns.commit = .+; o piso é ^[0-9a-f]{40}$")
}

test_root_version_pattern_loosened_denied if {
	c := json.patch(data.g9.contract, [{"op": "replace", "path": "/routes/~1/body/patterns/version", "value": "^.*$"}])
	denied_with_both(c, "/.body.patterns.version = ^.*$; o piso é ^(0|[1-9]")
}

test_root_patterns_removed_denied if {
	c := json.patch(data.g9.contract, [{"op": "remove", "path": "/routes/~1/body/patterns"}])
	denied_with(c, "routes[\"/\"].body.patterns ausente")
	denied_with_both(c, "/.body.patterns.commit = null")
	denied_with_both(c, "/.body.patterns.version = null")
}

test_root_schema_opened_denied if {
	c := json.patch(data.g9.contract, [{"op": "replace", "path": "/routes/~1/body/exact", "value": false}])
	denied_with(c, "routes[\"/\"].body.exact")
	denied_with_both(c, "/.body.exact = false; o piso é true (schema fechado")
}

test_root_extra_pattern_tightening_needs_canonical if {
	c := json.patch(data.g9.contract, [{"op": "add", "path": "/routes/~1/body/patterns/name", "value": "^esteira-agentica$"}])
	denied_with(c, "campo fora da lista branca")
	count(deny) == 0 with input as c with data.g9.contract as c
}

# o piso de fato aceita SHA completo e semver e recusa o que o 285f4c3 respondia
test_piso_patterns_semantics if {
	regex.match(commit_re, "0123456789abcdef0123456789abcdef01234567")
	not regex.match(commit_re, "unknown")
	not regex.match(commit_re, "0123456")
	regex.match(semver_re, "1.1.1")
	regex.match(semver_re, "2.0.0-rc.1+build.5")
	not regex.match(semver_re, "v1.1.1")
	not regex.match(semver_re, "unknown")
}
