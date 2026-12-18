'use strict';

/** Licenças permitidas (SPDX). Fora desta lista o gate W3 só avisa. */
const ALLOWED = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Python-2.0',
  'Unlicense',
]);

/** Aceita expressões SPDX simples: "MIT OR Apache-2.0", "(MIT AND CC-BY-3.0)". */
function isAllowed(license) {
  if (!license || typeof license !== 'string') return false;
  const clean = license.replace(/[()]/g, ' ').trim();
  if (/\bOR\b/.test(clean)) return clean.split(/\s+OR\s+/).some((part) => isAllowed(part));
  if (/\bAND\b/.test(clean)) return clean.split(/\s+AND\s+/).every((part) => isAllowed(part));
  return ALLOWED.has(clean);
}

/** W3: lê package-lock.json (v2/v3), que já traz a licença de cada pacote. */
function checkLockfileLicenses(lock) {
  const packages = (lock && lock.packages) || {};
  const offenders = [];
  let total = 0;
  for (const [path, info] of Object.entries(packages)) {
    if (path === '') continue; // o próprio projeto
    total++;
    if (!isAllowed(info.license)) {
      const name = path.replace(/^.*node_modules\//, '');
      offenders.push(`${name}@${info.version} ${info.license || 'SEM-LICENCA'}`);
    }
  }
  return {
    status: offenders.length === 0 ? 'pass' : 'warn',
    value: offenders.length,
    display: `${offenders.length} de ${total} pacotes fora da lista permitida`,
    errors: offenders,
  };
}

module.exports = { ALLOWED, isAllowed, checkLockfileLicenses };
