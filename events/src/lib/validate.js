/**
 * Validação contra events/schema/event.v1.json (o MESMO arquivo no Worker e no
 * teste do repositório). @cfworker/json-schema não usa eval/new Function, por
 * isso roda dentro do Worker.
 */
import { Validator } from '@cfworker/json-schema';

const LEAF_KEYWORDS = new Set([
  'required', 'type', 'enum', 'const', 'pattern', 'format', 'minimum', 'maximum',
  'minLength', 'maxLength', 'additionalProperties', 'anyOf', 'exclusiveMinimum', 'exclusiveMaximum',
]);

/** "#/data/gate" -> "data.gate" */
function pointerToField(location) {
  return String(location || '#')
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean)
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'))
    .join('.');
}

/** Converte a lista de erros do validador no campo mais específico. */
export function firstField(errors) {
  const leaves = errors.filter((e) => LEAF_KEYWORDS.has(e.keyword));
  // o erro mais fundo é o mais útil ("data.gate" em vez de "data")
  const pick = (leaves.length ? leaves : errors)
    .map((e) => {
      let field = pointerToField(e.instanceLocation);
      if (e.keyword === 'required') {
        const m = /property "([^"]+)"/.exec(e.error);
        if (m) field = field ? `${field}.${m[1]}` : m[1];
      }
      if (e.keyword === 'additionalProperties') {
        const m = /Property "([^"]+)"/i.exec(e.error);
        if (m) field = field ? `${field}.${m[1]}` : m[1];
      }
      return { field: field || '(raiz)', message: e.error, keyword: e.keyword, depth: field.split('.').length };
    })
    .sort((a, b) => b.depth - a.depth || (a.keyword === 'anyOf') - (b.keyword === 'anyOf'));
  return pick[0] || { field: '(raiz)', message: 'inválido', keyword: 'unknown' };
}

export function createValidator(schema) {
  const validator = new Validator(schema, '2020-12', false);
  return function validate(event) {
    if (event === null || typeof event !== 'object' || Array.isArray(event)) {
      return { ok: false, field: '(raiz)', message: 'o evento precisa ser um objeto JSON' };
    }
    const r = validator.validate(event);
    if (r.valid) return { ok: true };
    const { field, message } = firstField(r.errors);
    return { ok: false, field, message };
  };
}
