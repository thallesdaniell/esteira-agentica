'use strict';

/**
 * Promoções do ambiente: os commits de env/sandbox ASSINADOS pela chave atual do release
 * (correção 14 da Entrega 1, revalidação 13). É a lista de deploys do DORA.
 *
 * Só o job promote tem a chave privada, então ninguém mais acrescenta um deploy: a API de
 * Deployments aceita escrita de qualquer workflow com deployments: write e serve só para
 * exibição. Vale a chave pública do repositório (argocd/release-signing-key.asc), que
 * precisa ser a release_key de policy/data/argocd.json; as de revoked_keys não valem, nem
 * para promoções antigas: é a mesma regra do Argo CD.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const KEY_FILE = path.join(ROOT, 'argocd', 'release-signing-key.asc');
const ARGO_FILE = path.join(ROOT, 'policy', 'data', 'argocd.json');
const SHA_RE = /^[0-9a-f]{40}$/;

/** promotion.json de um commit assinado -> campos usados pelo DORA; lança se for incoerente. */
function parsePromotion(commit, committedAt, text) {
  const fail = (msg) => { throw new Error(`promoção ${commit}: ${msg}`); };
  let p;
  try {
    p = JSON.parse(text);
  } catch (err) {
    fail(`promotion.json ilegível (${err.message})`);
  }
  if (p.environment !== 'sandbox') fail(`environment ${JSON.stringify(p.environment)}`);
  if (!SHA_RE.test(p.source_commit || '')) fail(`source_commit ${JSON.stringify(p.source_commit)}`);
  if (!Number.isInteger(p.run_id)) fail(`run_id ${JSON.stringify(p.run_id)}`);
  return { commit, source_commit: p.source_commit, run_id: p.run_id, first: !p.previous_deploy_commit, committed_at: new Date(committedAt).toISOString() };
}

/**
 * Lê todos os commits de ref. Devolve { promotions, ignored: [{ commit, reason }] }, os dois do
 * mais novo para o mais antigo. Lança se a chave versionada não for a release_key atual.
 */
function readPromotions({ ref = 'origin/env/sandbox', cwd = ROOT, keyFile = KEY_FILE, argocd = JSON.parse(fs.readFileSync(ARGO_FILE, 'utf8')).argocd } = {}) {
  const home = fs.mkdtempSync('/tmp/dora-'); // caminho curto: limite do socket do gpg-agent
  fs.chmodSync(home, 0o700);
  const env = { ...process.env, GNUPGHOME: home, LC_ALL: 'C' };
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.error) throw r.error;
    return r;
  };
  const must = (cmd, args) => {
    const r = run(cmd, args);
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${(r.stderr || '').trim()}`);
    return r.stdout;
  };
  try {
    must('gpg', ['--batch', '--quiet', '--import', keyFile]);
    const keys = must('gpg', ['--batch', '--with-colons', '--list-keys']).split('\n').map((l) => l.split(':'));
    const primary = keys.flatMap((k, i) => (k[0] === 'pub' ? [keys.slice(i).find((x) => x[0] === 'fpr')[9]] : []));
    const want = argocd.release_key.fingerprint;
    const revoked = new Set(argocd.revoked_keys.flatMap((k) => [k.key_id, k.fingerprint]));
    if (primary.length !== 1 || primary[0] !== want) throw new Error(`${keyFile}: chave ${primary.join(', ')}, esperada só a release_key ${want}`);
    if (revoked.has(want)) throw new Error(`release_key ${want} está em revoked_keys`);

    const promotions = [];
    const ignored = [];
    for (const commit of must('git', ['rev-list', '--topo-order', ref]).split('\n').filter(Boolean)) {
      const status = run('git', ['-c', 'gpg.format=openpgp', '-c', 'gpg.program=gpg', 'verify-commit', '--raw', commit]).stderr;
      const field = (name) => (new RegExp(`^\\[GNUPG:\\] ${name} (.+)$`, 'm').exec(status) || [])[1];
      const valid = field('VALIDSIG');
      // GOODSIG: assinatura boa de chave nem expirada nem revogada; o último campo do VALIDSIG é a chave primária
      if (field('GOODSIG') && valid && valid.split(' ').pop() === want) {
        promotions.push(parsePromotion(commit, must('git', ['show', '-s', '--format=%cI', commit]).trim(), run('git', ['show', `${commit}:promotion.json`]).stdout));
        continue;
      }
      const key = (field('ERRSIG') || field('GOODSIG') || field('EXPKEYSIG') || field('REVKEYSIG') || field('BADSIG') || '').split(' ')[0];
      ignored.push({ commit, reason: !key ? 'sem assinatura' : revoked.has(key) ? `assinada pela chave revogada ${key}` : `assinatura não aceita (chave ${key})` });
    }
    return { promotions, ignored };
  } finally {
    spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env });
    fs.rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { parsePromotion, readPromotions };
