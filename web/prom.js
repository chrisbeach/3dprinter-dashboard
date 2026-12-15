// A minimal Prometheus HTTP API client: the queries behind the power gauge and its trend.

export class Prometheus {
  constructor(baseUrl, timeoutMs = 6000) {
    this.base = baseUrl.replace(/\/$/, '');
    this.timeout = timeoutMs;
  }

  /** Instant query → the first sample as a number, or null when there is none (or it is NaN). Throws when Prometheus
   *  does not answer, or answers with an error. */
  async query(promql) {
    const resp = await fetch(`${this.base}/api/v1/query?${new URLSearchParams({ query: promql })}`, { signal: AbortSignal.timeout(this.timeout) });
    const payload = await resp.json();
    if (payload.status !== 'success') throw new Error(`prometheus error: ${payload.error ?? resp.status}`);
    const result = payload.data.result ?? [];
    if (!result.length) return null;
    const v = parseFloat(result[0].value[1]);
    return Number.isNaN(v) ? null : v;
  }

  /** Range query over the last `seconds`, a sample every `step` s → the first series as [[t, v]] (NaN dropped); [] when
   *  there is none. Throws as query does. */
  async range(promql, seconds, step) {
    const end = Math.floor(Date.now() / 1000);
    const q = new URLSearchParams({ query: promql, start: String(end - seconds), end: String(end), step: String(step) });
    const resp = await fetch(`${this.base}/api/v1/query_range?${q}`, { signal: AbortSignal.timeout(this.timeout) });
    const payload = await resp.json();
    if (payload.status !== 'success') throw new Error(`prometheus error: ${payload.error ?? resp.status}`);
    return (payload.data.result?.[0]?.values ?? []).map(([t, v]) => [Number(t), parseFloat(v)]).filter(([, v]) => !Number.isNaN(v));
  }
}

/** The power figure (config.js `power`) → {ok, value, age, trend}: `ok` when Prometheus answered its query, `value`
 *  the watts or null, `age` seconds by its `ageQuery` (0 without one; null when that failed), `trend` its last
 *  `seconds` as [[t, watts]] ([] when that failed). */
export async function readPower(prom, power, { seconds = 7200, step = 60 } = {}) {
  const [value, age, trend] = await Promise.allSettled([prom.query(power.query), power.ageQuery ? prom.query(power.ageQuery) : 0,
    prom.range(power.query, seconds, step)]);
  return {
    ok: value.status === 'fulfilled',
    value: value.status === 'fulfilled' ? value.value : null,
    age: age.status === 'fulfilled' ? age.value : null,
    trend: trend.status === 'fulfilled' ? trend.value : [],
  };
}
