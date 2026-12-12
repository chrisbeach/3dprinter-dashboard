// The page's configuration: config.json from the service, the dev overrides in the address, and the service's URLs.
// Pure apart from loadConfig's fetch (which can be passed in); tested by `node tools/test_config.mjs`.
//
// config.json: {"name": str|null, "plan": str|null, "toolpath": str|null,
//               "power": null | {"prometheus": str, "query": str, "ageQuery": str|null, "label": str|null, "unit": str|null}}
// `plan` and `toolpath` are the URLs of an external plan service (the job's layer plan and settings, and its outer
// walls for the camera overlay); `power` a Prometheus query for the printer's power draw. Each is optional: without
// it the page leaves that feature out.

export const DEFAULT_NAME = 'BAMBU LAB';
export const MOCK_SOURCE = 'mock'; // a plan, toolpath or Prometheus answered by printer-mock.js

/** The mock's configuration (`?mock`): every optional feature on, each answered by printer-mock.js. */
export const MOCK_CONFIG = {
  name: 'BAMBU LAB', plan: MOCK_SOURCE, toolpath: MOCK_SOURCE,
  power: { prometheus: MOCK_SOURCE, query: 'printer_power_watts', ageQuery: 'printer_power_age_seconds', label: 'SMART PLUG', unit: 'WATTS' },
};

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Anything (a parsed config.json, or null) → {name, plan, toolpath, power}: a missing or malformed field is its
 *  default — the default name, no plan, no toolpath, no power. Power needs both `prometheus` and `query`. */
export function normaliseConfig(raw) {
  const c = isObject(raw) ? raw : {};
  const p = isObject(c.power) ? c.power : {};
  const power = text(p.prometheus) && text(p.query)
    ? { prometheus: text(p.prometheus), query: text(p.query), ageQuery: text(p.ageQuery), label: text(p.label) ?? 'POWER', unit: text(p.unit) ?? 'WATTS' }
    : null;
  return { name: text(c.name) ?? DEFAULT_NAME, plan: text(c.plan), toolpath: text(c.toolpath), power };
}

/**
 * A config (normaliseConfig's) with the address's overrides → what the page runs on:
 *   mock      the feed is printer-mock.js's (`?mock` without `?printerfeed`)
 *   feed      the service's event stream: `printer/events` beside the page, or `?printerfeed=<url>`; null in mock
 *   video     its camera relay, ws: or wss: as the feed is http: or https:, or `?printervideo=<url>`; null in mock
 *   plan, toolpath   the plan service's URLs, `?printerplan=` / `?printertoolpath=` overriding; MOCK_SOURCE when the
 *             mock feed answers a configured one itself; null when not configured (`?printeroverlay=0`: no toolpath)
 *   power     the config's, `?prom=<url>` overriding its Prometheus; MOCK_SOURCE's under `?mock`; null when not configured
 * `base`: the page's own URL.
 */
export function resolveConfig(config, params, base) {
  const feedParam = params.get('printerfeed');
  const mock = params.has('mock') && !feedParam;
  const feed = new URL(feedParam ?? 'printer/events', base);
  const video = new URL('video', feed);
  video.protocol = video.protocol === 'https:' ? 'wss:' : 'ws:';
  const source = (key, param) => {
    if (params.has(param)) return text(params.get(param));
    if (!config[key]) return null;
    return mock ? MOCK_SOURCE : config[key];
  };
  const power = config.power && { ...config.power, prometheus: params.has('mock') ? MOCK_SOURCE : params.get('prom') ?? config.power.prometheus };
  return {
    mock,
    name: config.name,
    feed: mock ? null : feed.href,
    video: params.get('printervideo') ?? (mock ? null : video.href),
    plan: source('plan', 'printerplan'),
    toolpath: params.get('printeroverlay') === '0' ? null : source('toolpath', 'printertoolpath'),
    power,
  };
}

/** config.json beside the page (`?config=<url>` names another; under the mock feed the mock's own unless one is
 *  named) → normaliseConfig's. A 404, a network error or bad JSON is the defaults: the page still runs as plain
 *  static files. */
export async function loadConfig(params, base, fetcher = globalThis.fetch) {
  const named = params.get('config');
  if (params.has('mock') && !params.get('printerfeed') && !named) return normaliseConfig(MOCK_CONFIG);
  try {
    const r = await fetcher(new URL(named || 'config.json', base), { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    return normaliseConfig(r.ok ? await r.json() : null);
  } catch {
    return normaliseConfig(null);
  }
}
