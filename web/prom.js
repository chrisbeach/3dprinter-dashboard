// A minimal Prometheus HTTP API client: the instant queries behind the power gauge.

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
}

/** The power figure (config.js `power`) → {ok, value, age}: `ok` when Prometheus answered its query, `value` the
 *  watts or null, `age` seconds by its `ageQuery` (0 without one; null when that failed). */
export async function readPower(prom, power) {
  const [value, age] = await Promise.allSettled([prom.query(power.query), power.ageQuery ? prom.query(power.ageQuery) : 0]);
  return {
    ok: value.status === 'fulfilled',
    value: value.status === 'fulfilled' ? value.value : null,
    age: age.status === 'fulfilled' ? age.value : null,
  };
}
