// @ts-check
import { gunzipSync } from 'node:zlib';

/**
 * @typedef {{ loc: string, lastmod?: string }} SitemapEntry
 * @typedef {{ type: 'urlset' | 'sitemapindex', entries: SitemapEntry[] }} ParsedSitemap
 */

const ENTITIES = /** @type {Record<string, string>} */ ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });

/** @param {string} s */
export function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, name) => {
    const n = String(name).toLowerCase();
    if (n.startsWith('#x')) return String.fromCodePoint(parseInt(n.slice(2), 16));
    if (n.startsWith('#')) return String.fromCodePoint(parseInt(n.slice(1), 10));
    return ENTITIES[n] ?? whole;
  });
}

/** @param {string} block @param {string} tag */
function readTag(block, tag) {
  const m = block.match(new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'i'));
  if (!m) return undefined;
  const raw = m[1].trim();
  const cdata = raw.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return cdata ? cdata[1].trim() : decodeXml(raw);
}

/**
 * Parse a sitemap (<urlset>) or sitemap index (<sitemapindex>). Namespace prefixes are ignored.
 * @param {string} xml
 * @returns {ParsedSitemap}
 */
export function parseSitemap(xml) {
  const isIndex = /<(?:[\w-]+:)?sitemapindex\b/i.test(xml);
  const tag = isIndex ? 'sitemap' : 'url';
  const blocks = xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>[\\s\\S]*?</(?:[\\w-]+:)?${tag}>`, 'gi')) ?? [];
  /** @type {SitemapEntry[]} */
  const entries = [];
  for (const block of blocks) {
    const loc = readTag(block, 'loc');
    if (!loc) continue;
    const lastmod = readTag(block, 'lastmod');
    entries.push(lastmod ? { loc, lastmod } : { loc });
  }
  return { type: isIndex ? 'sitemapindex' : 'urlset', entries };
}

/**
 * Keep an entry when there is no cut-off, when it has no usable lastmod (we can't tell), or when
 * its lastmod is on or after the cut-off.
 * @param {string | undefined} lastmod
 * @param {Date | undefined} since
 */
function isRecent(lastmod, since) {
  if (!since || !lastmod) return true;
  const t = Date.parse(lastmod);
  return Number.isNaN(t) || t >= since.getTime();
}

/**
 * Turn a --since value into a date: an ISO date or time (2026-12-01, 2026-12-01T10:00Z) or a
 * duration back from now (7d, 12h).
 * @param {string} value
 * @param {number} [now]
 */
export function parseSince(value, now = Date.now()) {
  const m = /^(\d+)([dh])$/.exec(value.trim());
  if (m) return new Date(now - Number(m[1]) * (m[2] === 'd' ? 86_400_000 : 3_600_000));
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new Error(`--since must be a date (2026-12-01) or a duration (7d, 12h), got "${value}"`);
  return new Date(t);
}

/** @param {Uint8Array} bytes */
function decodeBody(bytes) {
  const gz = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  return (gz ? gunzipSync(bytes) : Buffer.from(bytes)).toString('utf8');
}

/**
 * Read every page URL from a sitemap, following sitemap indexes. Gzipped sitemaps are fine.
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch, since?: Date, maxSitemaps?: number, timeoutMs?: number }} [options]
 * @returns {Promise<{ urls: string[], sitemaps: string[] }>}
 */
export async function collectSitemapUrls(url, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxSitemaps = options.maxSitemaps ?? 50;
  const since = options.since;
  /** @type {string[]} */
  const queue = [url];
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {Set<string>} */
  const urls = new Set();

  while (queue.length > 0) {
    const next = /** @type {string} */ (queue.shift());
    if (seen.has(next)) continue;
    if (seen.size >= maxSitemaps) throw new Error(`More than ${maxSitemaps} sitemaps: stopping (raise maxSitemaps if this is expected)`);
    seen.add(next);
    const res = await fetchImpl(next, {
      headers: { accept: 'application/xml, text/xml;q=0.9, */*;q=0.5' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });
    if (!res.ok) throw new Error(`Sitemap ${next}: HTTP ${res.status}`);
    const parsed = parseSitemap(decodeBody(new Uint8Array(await res.arrayBuffer())));
    for (const entry of parsed.entries) {
      if (parsed.type === 'sitemapindex') {
        queue.push(new URL(entry.loc, next).href);
      } else if (isRecent(entry.lastmod, since)) {
        urls.add(new URL(entry.loc, next).href);
      }
    }
  }
  return { urls: [...urls], sitemaps: [...seen] };
}
