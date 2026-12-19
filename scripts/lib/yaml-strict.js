'use strict';

/**
 * Leitura ESTRITA de YAML antes do conftest (G7, correção 5 da Entrega 1).
 *
 * O conftest (e o Go yaml que ele usa) aceita chave duplicada num mapa e fica com
 * o ÚLTIMO valor; outros leitores (kubectl, Argo CD, um patch) podem ficar com o
 * primeiro. Um manifesto com `successCondition` duas vezes, a canônica por último,
 * passaria na igualdade estrita do G7 e chegaria ao cluster com a outra.
 *
 * Aqui o YAML é lido por um subconjunto estrito, suficiente para os manifestos de
 * deploy/, argocd/ e cluster/: mapas e listas em bloco, escalares simples ou entre
 * aspas, escalares de bloco (| e >) e coleções de fluxo numa linha só
 * ({ a: 1 }, ["x"]). Tudo o que muda o significado de uma chave fora desse
 * subconjunto é RECUSADO (falha fechada): âncora (&), alias (*), chave de merge
 * (<<), tag (!), chave complexa (?), tabulação na indentação e coleção de fluxo
 * em mais de uma linha. Chave repetida no mesmo mapa (inclusive "a" e a) reprova
 * com o arquivo, a linha das duas ocorrências e o caminho.
 *
 * Sem dependências; puro (testado em test/scripts/yaml-strict.test.js).
 */

const fs = require('node:fs');
const path = require('node:path');

/** Remove o comentário de uma linha (# fora de aspas, no início ou depois de espaço). */
function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (q === '"' && ch === '\\') i++;
      else if (ch === q) {
        if (q === "'" && line[i + 1] === "'") i++;
        else q = null;
      }
    } else if (ch === '"' || ch === "'") {
      // aspas só abrem no início de um escalar
      const prev = line.slice(0, i).trimEnd();
      if (prev === '' || /[:\-[{,]$/.test(prev)) q = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/** Lê uma chave no início de s: { key, rest } ou null (não é par chave: valor). */
function readKey(s) {
  let m;
  if (s[0] === '"') {
    m = /^"((?:[^"\\]|\\.)*)"\s*:(?:\s|$)/.exec(s);
    if (m) return { key: JSON.parse(`"${m[1]}"`), rest: s.slice(m[0].length) };
    return null;
  }
  if (s[0] === "'") {
    m = /^'((?:[^']|'')*)'\s*:(?:\s|$)/.exec(s);
    if (m) return { key: m[1].replace(/''/g, "'"), rest: s.slice(m[0].length) };
    return null;
  }
  m = /^([^\s:#[\]{},][^:#]*?|[^\s:#[\]{},])\s*:(?:\s|$)/.exec(s);
  if (m) return { key: m[1], rest: s.slice(m[0].length) };
  return null;
}

const FORBIDDEN = [
  { re: /^&/, what: 'âncora (&)' },
  { re: /^\*/, what: 'alias (*)' },
  { re: /^!/, what: 'tag (!)' },
];

/**
 * Coleção de fluxo numa linha ({...} ou [...]): confere chaves repetidas em cada
 * mapa e o balanceamento. Devolve a lista de erros.
 */
function checkFlow(text, where) {
  const errors = [];
  const stack = []; // { type: '{'|'[', keys: Map, expectKey }
  let i = 0;
  let token = '';
  const flushKey = () => {
    const top = stack[stack.length - 1];
    if (top && top.type === '{' && top.expectKey) {
      const raw = token.trim();
      if (raw) {
        let key = raw;
        if (/^".*"$/.test(raw)) key = JSON.parse(raw);
        else if (/^'.*'$/.test(raw)) key = raw.slice(1, -1).replace(/''/g, "'");
        if (key === '<<') errors.push(`${where}: chave de merge (<<) não é aceita`);
        if (top.keys.has(key)) errors.push(`${where}: chave "${key}" repetida no mesmo mapa de fluxo`);
        top.keys.add(key);
      }
      top.expectKey = false;
    }
    token = '';
  };
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const end = ch === '"' ? /^"(?:[^"\\]|\\.)*"/.exec(text.slice(i)) : /^'(?:[^']|'')*'/.exec(text.slice(i));
      if (!end) return [...errors, `${where}: aspas sem fechamento`];
      token += end[0];
      i += end[0].length - 1;
    } else if (ch === '{' || ch === '[') {
      if (token.trim()) return [...errors, `${where}: coleção de fluxo malformada`];
      token = '';
      stack.push({ type: ch, keys: new Set(), expectKey: ch === '{' });
    } else if (ch === '}' || ch === ']') {
      const top = stack.pop();
      if (!top || (top.type === '{') !== (ch === '}')) return [...errors, `${where}: coleção de fluxo desbalanceada`];
      token = '';
      const parent = stack[stack.length - 1];
      if (parent && parent.type === '{') parent.expectKey = false;
    } else if (ch === ':' && stack.length && stack[stack.length - 1].type === '{' && stack[stack.length - 1].expectKey) {
      flushKey();
    } else if (ch === ',') {
      const top = stack[stack.length - 1];
      if (!top) return [...errors, `${where}: vírgula fora de coleção de fluxo`];
      token = '';
      if (top.type === '{') top.expectKey = true;
    } else {
      if (/[&*!]/.test(ch) && token.trim() === '') errors.push(`${where}: âncora, alias ou tag em coleção de fluxo não é aceito`);
      token += ch;
    }
    if (stack.length === 0) {
      const rest = text.slice(i + 1).trim();
      if (rest) return [...errors, `${where}: texto depois da coleção de fluxo: ${rest}`];
      return errors;
    }
  }
  return [...errors, `${where}: coleção de fluxo em mais de uma linha não é aceita (YAML estrito)`];
}

/**
 * Confere um texto YAML (vários documentos separados por ---). Devolve
 * { errors: [...] }; sem erros = nenhuma chave repetida e nenhum construto recusado.
 */
function checkYaml(text, file = '<yaml>') {
  const errors = [];
  const lines = String(text).split(/\r?\n/);
  let stack = []; // { indent, keys: Map(key -> linha), path }
  let block = null; // { parentIndent } dentro de escalar de bloco
  let doc = 1;

  const where = (n) => `${file}:${n}`;

  const valueChecks = (val, n, keyPath) => {
    const v = val.trim();
    if (!v) return;
    for (const f of FORBIDDEN) if (f.re.test(v)) errors.push(`${where(n)}: ${f.what} em ${keyPath || 'raiz'} não é aceita (YAML estrito)`);
    if (v[0] === '{' || v[0] === '[') errors.push(...checkFlow(v, where(n)));
  };

  const enterKey = (key, indent, n, rest) => {
    while (stack.length && stack[stack.length - 1].indent > indent) stack.pop();
    let top = stack[stack.length - 1];
    if (!top || top.indent < indent) {
      const parentPath = top ? top.lastPath : '';
      top = { indent, keys: new Map(), path: parentPath, lastPath: parentPath };
      stack.push(top);
    }
    const keyPath = top.path ? `${top.path}.${key}` : key;
    if (key === '<<') errors.push(`${where(n)}: chave de merge (<<) não é aceita (YAML estrito)`);
    if (top.keys.has(key)) {
      errors.push(`${where(n)}: chave "${key}" repetida em ${keyPath} (documento ${doc}; primeira na linha ${top.keys.get(key)}): YAML com chave duplicada é recusado antes do conftest (o conftest fica com o último valor, outros leitores podem ficar com o primeiro)`);
    } else {
      top.keys.set(key, n);
    }
    top.lastPath = keyPath;
    const r = rest.trim();
    if (/^[|>][-+0-9]*$/.test(r)) block = { parentIndent: indent };
    else valueChecks(r, n, keyPath);
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const n = idx + 1;
    const raw = lines[idx];
    if (block) {
      const ind = raw.length - raw.trimStart().length;
      if (raw.trim() === '' || ind > block.parentIndent) continue;
      block = null;
    }
    const line = stripComment(raw).replace(/\s+$/, '');
    if (line.trim() === '') continue;
    if (/^---(\s|$)/.test(line) || /^\.\.\.(\s|$)/.test(line)) {
      stack = [];
      doc += /^---/.test(line) ? 1 : 0;
      continue;
    }
    if (/^%/.test(line)) {
      errors.push(`${where(n)}: diretiva YAML não é aceita (YAML estrito)`);
      continue;
    }
    const lead = /^[ ]*/.exec(line)[0].length;
    if (line[lead] === '\t' || /^\s*\t/.test(line)) {
      errors.push(`${where(n)}: tabulação na indentação não é aceita`);
      continue;
    }
    let col = lead;
    let content = line.slice(lead);
    // itens de lista: "- ", possivelmente aninhados ("- - x")
    let itemStarted = false;
    while (/^-(\s|$)/.test(content)) {
      while (stack.length && stack[stack.length - 1].indent > col) stack.pop();
      const parent = stack[stack.length - 1];
      const parentPath = parent ? parent.lastPath : '';
      const after = content.slice(1);
      const sp = /^\s*/.exec(after)[0].length;
      col += 1 + sp;
      content = after.slice(sp);
      // cada item abre um mapa novo na coluna do conteúdo
      stack.push({ indent: col, keys: new Map(), path: `${parentPath}[]`, lastPath: `${parentPath}[]` });
      itemStarted = true;
    }
    if (content === '') continue;
    if (/^\?(\s|$)/.test(content)) {
      errors.push(`${where(n)}: chave complexa (?) não é aceita (YAML estrito)`);
      continue;
    }
    const kv = readKey(content);
    if (kv) {
      enterKey(kv.key, col, n, kv.rest);
    } else {
      // escalar ou coleção de fluxo sozinho (item de lista ou continuação)
      if (!itemStarted && (content[0] === '{' || content[0] === '[')) {
        // documento ou valor de fluxo na raiz / continuação: confere mesmo assim
      }
      const top = stack[stack.length - 1];
      valueChecks(content, n, top ? top.lastPath : '');
      if (/^[|>][-+0-9]*$/.test(content.trim())) block = { parentIndent: col - 1 };
    }
  }
  return { errors };
}

/** Confere todos os .yaml/.yml de uma lista de diretórios (recursivo). */
function checkDirs(dirs) {
  const errors = [];
  let files = 0;
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.ya?ml$/i.test(e.name)) {
        files++;
        errors.push(...checkYaml(fs.readFileSync(full, 'utf8'), full).errors);
      }
    }
  };
  dirs.forEach(walk);
  return { files, errors };
}

/** Resultado no formato dos parsers de gate. */
function gateResult({ files, errors }) {
  return {
    status: files === 0 ? 'error' : errors.length === 0 ? 'pass' : 'fail',
    value: errors.length,
    display: files === 0 ? 'nenhum YAML encontrado no pacote renderizado' : errors.length === 0 ? `${files} arquivo(s) YAML sem chave duplicada nem construto fora do subconjunto estrito` : `${errors.length} problema(s) de YAML estrito em ${files} arquivo(s)`,
    errors,
  };
}

module.exports = { checkYaml, checkFlow, checkDirs, gateResult, stripComment, readKey };
