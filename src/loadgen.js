'use strict';

/**
 * Gerador de carga sintética do sandbox (deploy/loadgen.yaml). Roda na
 * MESMA imagem do app: assim todo workload em deploy/ usa só a imagem
 * ghcr.io/thallesdaniell/esteira-agentica referenciada por digest (G7).
 * Sem tráfego a análise do canary (G9) não tem taxa de erro para medir.
 *
 * Uma conexão TCP NOVA por requisição (agent: false), como o curl fazia: com
 * keep-alive o kube-proxy prende as conexões nos pods antigos e o canary quase
 * não recebe tráfego (a análise mediu 0% de erro com FAULT_RATE=0.6 no teste local).
 */

const http = require('node:http');

/** GET sem keep-alive; resolve com o status HTTP. */
function get(url, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent: false, signal, headers: { connection: 'close' } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
  });
}

/** Uma rodada: `burst` requisições em paralelo. Devolve {ok, failed}. */
async function round({ url, burst = 10, timeoutMs = 2000, fetchImpl = get }) {
  const results = await Promise.allSettled(
    Array.from({ length: burst }, () => fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) }).then((r) => r.status)),
  );
  const ok = results.filter((r) => r.status === 'fulfilled' && r.value < 500).length;
  return { ok, failed: burst - ok };
}

/** Repete rodadas até `rounds` (Infinity = para sempre) com pausa `pauseMs`. */
async function run({ url, rounds = Infinity, pauseMs = 200, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ...opts }) {
  const total = { ok: 0, failed: 0 };
  for (let i = 0; i < rounds; i++) {
    const r = await round({ url, ...opts });
    total.ok += r.ok;
    total.failed += r.failed;
    await sleep(pauseMs);
  }
  return total;
}

/* node:coverage disable */
if (require.main === module) {
  const url = process.env.TARGET_URL || 'http://web/';
  console.log(JSON.stringify({ msg: 'loadgen', url }));
  run({ url }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
/* node:coverage enable */

module.exports = { get, round, run };
