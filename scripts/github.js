'use strict';

/**
 * Cliente mínimo da API REST do GitHub (fetch nativo do Node 22).
 * Token: GITHUB_TOKEN ou GH_TOKEN. Nunca é impresso.
 */

const API = process.env.GITHUB_API_URL || 'https://api.github.com';

function token() {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
}

async function gh(method, path, body, { allow404 = false } = {}) {
  const t = token();
  if (!t) throw new Error('GITHUB_TOKEN/GH_TOKEN ausente');
  const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${t}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'esteira-agentica-ci',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (allow404 && res.status === 404) return null;
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub API ${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

/** Bytes de um download (ex.: zip de artefato; segue o redirect sem repassar o token). */
async function ghBuffer(path) {
  const t = token();
  if (!t) throw new Error('GITHUB_TOKEN/GH_TOKEN ausente');
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${t}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'esteira-agentica-ci' } });
  if (!res.ok) throw new Error(`GitHub API GET ${path} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Pagina um endpoint que devolve lista (ou {key: [...]}) até acabar. */
async function paginate(path, key, { max = 1000 } = {}) {
  const out = [];
  for (let page = 1; out.length < max; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const data = await gh('GET', `${path}${sep}per_page=100&page=${page}`);
    const items = key ? data[key] : data;
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

/** URL do job atual (para o campo log_url); cai para a URL do run. */
async function currentJobUrl(env = process.env) {
  const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, RUNNER_NAME: runner } = env;
  const runUrl = repo && runId ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${runId}` : null;
  if (!repo || !runId || !token()) return runUrl;
  try {
    const jobs = await paginate(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt || 1}/jobs`, 'jobs');
    const mine =
      jobs.find((j) => j.status === 'in_progress' && j.runner_name === runner) ||
      jobs.find((j) => j.status === 'in_progress' && env.GATE_JOB_NAME && j.name.endsWith(env.GATE_JOB_NAME));
    return mine ? mine.html_url : runUrl;
  } catch (err) {
    console.warn(`aviso: não consegui descobrir a URL do job (${err.message})`);
    return runUrl;
  }
}

/** Data do primeiro commit do PR que levou este commit para a main (lead time DORA). */
async function firstCommitOfPr(repo, sha, cache = new Map()) {
  if (cache.has(sha)) return cache.get(sha);
  let result = null;
  try {
    const pulls = await gh('GET', `/repos/${repo}/commits/${sha}/pulls`, null, { allow404: true });
    const pr = (pulls || []).find((p) => p.merged_at) || (pulls || [])[0];
    if (pr) {
      const commits = await paginate(`/repos/${repo}/pulls/${pr.number}/commits`);
      const dates = commits.map((c) => Date.parse(c.commit.author.date)).filter(Number.isFinite);
      if (dates.length) result = new Date(Math.min(...dates)).toISOString();
    }
  } catch (err) {
    console.warn(`aviso: sem PR para ${sha.slice(0, 7)} (${err.message.slice(0, 80)})`);
  }
  cache.set(sha, result);
  return result;
}

module.exports = { gh, ghBuffer, paginate, currentJobUrl, token, firstCommitOfPr };
