'use strict';

const crypto = require('node:crypto');

/**
 * Normaliza uma mensagem de erro para que a mesma falha gere sempre a mesma
 * assinatura, independentemente de onde e quando rodou.
 *
 * Remove: caminhos temporários e do runner, números de linha/coluna,
 * timestamps, durações, SHAs/UUIDs e diferenças de espaço/caixa.
 * Mantém: identificadores estáveis como IDs de regra e CVE-AAAA-NNNN.
 */
function normalizeMessage(message, { roots = defaultRoots() } = {}) {
  if (message === null || message === undefined) return '';
  const text = Array.isArray(message) ? message.join('\n') : String(message);

  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => normalizeLine(stripRoots(line, roots)))
    .filter(Boolean);

  // Ordem das linhas não é significativa (ferramentas paralelas variam).
  return [...new Set(lines)].sort().join('\n');
}

function defaultRoots() {
  const roots = [process.cwd()];
  if (process.env.GITHUB_WORKSPACE) roots.push(process.env.GITHUB_WORKSPACE);
  return roots;
}

function stripRoots(line, roots) {
  let s = line;
  for (const root of roots) {
    if (root && root.length > 1) s = s.split(root.replace(/\/$/, '') + '/').join('');
  }
  return s;
}

const TEMP_PREFIXES = [
  // runner do GitHub Actions: /home/runner/work/<repo>/<repo>/
  /\/home\/runner\/work\/[^/\s]+\/[^/\s]+\//g,
  /\/github\/workspace\//g,
  // diretórios temporários (Linux, macOS, Windows)
  /(?:\/private)?\/var\/folders\/[^\s'"]*?\/T\/[^/\s'"]+\//g,
  /\/tmp\/[^/\s'"]+\//g,
  /\/tmp\//g,
  /[A-Za-z]:\\(?:Users\\[^\\\s]+\\AppData\\Local\\Temp|Windows\\Temp)\\[^\\\s]*\\?/g,
];

function normalizeLine(line) {
  let s = line;
  for (const re of TEMP_PREFIXES) s = s.replace(re, '');
  s = s
    // timestamps ISO-8601 e horários
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<ts>')
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<time>')
    // UUIDs e hashes hexadecimais longos (commits, digests)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\bsha256:[0-9a-f]{64}\b/gi, '<digest>')
    .replace(/\b[0-9a-f]{12,64}\b/gi, '<hex>')
    // arquivo:linha:coluna e arquivo:linha
    .replace(/(\.[A-Za-z]{1,5}):\d+(?::\d+)?/g, '$1')
    // "line 12", "linha 12", "line 12, column 3", "(12:5)", "at 12:5"
    .replace(/\b(?:line|linha|ln)\s*\d+(?:\s*,?\s*(?:column|coluna|col)\s*\d+)?/gi, '')
    .replace(/\(\d+:\d+\)/g, '')
    .replace(/\b\d+:\d+\b/g, '')
    // durações
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|sec|seconds|segundos)\b/gi, '<dur>')
    // ponteiros de memória e PIDs
    .replace(/\b0x[0-9a-f]+\b/gi, '<addr>')
    .replace(/\bpid[=: ]\d+\b/gi, 'pid')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

/** Assinatura curta (16 hex) do erro normalizado; null quando não há erro. */
function errorSignature(message, options) {
  const normalized = normalizeMessage(message, options);
  if (!normalized) return null;
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

module.exports = { normalizeMessage, normalizeLine, errorSignature };
