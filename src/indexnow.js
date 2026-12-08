// @ts-check

export const DEFAULT_ENDPOINT = 'https://api.indexnow.org/indexnow';
/** IndexNow accepts up to 10,000 URLs in one request. */
export const MAX_URLS_PER_REQUEST = 10_000;

/** What each IndexNow status code means, from the protocol documentation at indexnow.org. */
export const STATUS_MEANING = /** @type {Record<number, string>} */ ({
  200: 'OK: the URLs were submitted',
  202: 'Accepted: the URLs were received and the key will be checked',
  400: 'Bad request: the request format is invalid',
  403: 'Forbidden: the key is not valid (key file missing, or its content does not match)',
  422: 'Unprocessable: the URLs do not belong to the host, or the key does not match the protocol',
  429: 'Too many requests: you are submitting too often',
});

/**
 * @typedef {{ host: string, key: string, keyLocation?: string, urlList: string[] }} Payload
 * @typedef {{ host: string, urls: number, status: number, ok: boolean, meaning: string }} SubmitResult
 */

/** A key is 8 to 128 characters of a-z, A-Z, 0-9 and hyphen. @param {string} key */
export function isValidKey(key) {
  return /^[A-Za-z0-9-]{8,128}$/.test(key);
}

/**
 * Read a URL list: one URL per line; blank lines and lines starting with # are skipped.
 * @param {string} text
 */
export function parseUrlList(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

/**
 * Split URLs by host (IndexNow wants one host per request) and drop anything that is not http(s).
 * @param {string[]} urls
 * @returns {{ byHost: Map<string, string[]>, rejected: string[] }}
 */
export function groupByHost(urls) {
  /** @type {Map<string, string[]>} */
  const byHost = new Map();
  /** @type {string[]} */
  const rejected = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const raw of urls) {
    const text = raw.trim();
    if (!text) continue;
    let url;
    try {
      url = new URL(text);
    } catch {
      rejected.push(text);
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      rejected.push(text);
      continue;
    }
    url.hash = '';
    const href = url.href;
    if (seen.has(href)) continue;
    seen.add(href);
    const list = byHost.get(url.host) ?? [];
    list.push(href);
    byHost.set(url.host, list);
  }
  return { byHost, rejected };
}

/**
 * Build the request bodies: one per host, split into chunks of at most 10,000 URLs.
 * @param {{ urls: string[], key: string, keyLocation?: string, chunkSize?: number }} input
 * @returns {{ payloads: Payload[], rejected: string[] }}
 */
export function buildPayloads({ urls, key, keyLocation, chunkSize = MAX_URLS_PER_REQUEST }) {
  if (!isValidKey(key)) throw new Error('The key must be 8-128 characters of a-z, A-Z, 0-9 and hyphen.');
  const { byHost, rejected } = groupByHost(urls);
  const keyHost = keyLocation ? new URL(keyLocation).host : undefined;
  /** @type {Payload[]} */
  const payloads = [];
  for (const [host, list] of byHost) {
    if (keyHost && keyHost !== host) {
      throw new Error(`--key-location is on ${keyHost}, but some URLs are on ${host}. The key file must be on the same host as the URLs.`);
    }
    for (let i = 0; i < list.length; i += chunkSize) {
      /** @type {Payload} */
      const payload = { host, key, urlList: list.slice(i, i + chunkSize) };
      if (keyLocation) payload.keyLocation = keyLocation;
      payloads.push(payload);
    }
  }
  return { payloads, rejected };
}

/**
 * Check that the key file is published where search engines will look for it: keyLocation, or
 * /<key>.txt at the root of the site that siteUrl belongs to.
 * @param {{ siteUrl: string, key: string, keyLocation?: string, fetchImpl?: typeof fetch }} input
 * @returns {Promise<{ ok: boolean, url: string, reason?: string }>}
 */
export async function verifyKeyFile({ siteUrl, key, keyLocation, fetchImpl = fetch }) {
  const url = keyLocation ?? new URL(`/${key}.txt`, siteUrl).href;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, url, reason: `HTTP ${res.status}` };
    const body = (await res.text()).trim();
    return body === key ? { ok: true, url } : { ok: false, url, reason: 'the file does not contain exactly the key' };
  } catch (err) {
    return { ok: false, url, reason: /** @type {Error} */ (err).message };
  }
}

/**
 * Send one payload to an IndexNow endpoint.
 * @param {Payload} payload
 * @param {{ endpoint?: string, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<SubmitResult>}
 */
export async function submit(payload, options = {}) {
  const res = await (options.fetchImpl ?? fetch)(options.endpoint ?? DEFAULT_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  return {
    host: payload.host,
    urls: payload.urlList.length,
    status: res.status,
    ok: res.status === 200 || res.status === 202,
    meaning: STATUS_MEANING[res.status] ?? `Unexpected response (${res.status} ${res.statusText})`,
  };
}
