import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { collectSitemapUrls, decodeXml, parseSince, parseSitemap } from '../src/index.js';

test('parseSitemap reads a urlset with entities, CDATA, prefixes and lastmod', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sm:url><sm:loc>https://example.com/a?x=1&amp;y=2</sm:loc><sm:lastmod>2026-12-01</sm:lastmod></sm:url>
  <sm:url>
    <sm:loc><![CDATA[ https://example.com/b ]]></sm:loc>
  </sm:url>
  <sm:url><sm:lastmod>2026-12-02</sm:lastmod></sm:url>
</sm:urlset>`;
  assert.deepEqual(parseSitemap(xml), {
    type: 'urlset',
    entries: [{ loc: 'https://example.com/a?x=1&y=2', lastmod: '2026-12-01' }, { loc: 'https://example.com/b' }],
  });
});

test('parseSitemap reads a sitemap index', () => {
  const xml = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://example.com/pages.xml</loc></sitemap>
  <sitemap><loc>https://example.com/posts.xml.gz</loc><lastmod>2026-11-30T08:00:00Z</lastmod></sitemap>
</sitemapindex>`;
  const parsed = parseSitemap(xml);
  assert.equal(parsed.type, 'sitemapindex');
  assert.deepEqual(
    parsed.entries.map((e) => e.loc),
    ['https://example.com/pages.xml', 'https://example.com/posts.xml.gz'],
  );
});

test('decodeXml handles named and numeric entities', () => {
  assert.equal(decodeXml('a&amp;b &lt;c&gt; &#233;&#xE9; &quot;q&quot; &apos;s&apos; &unknown;'), 'a&b <c> éé "q" \'s\' &unknown;');
});

test('parseSince accepts durations and dates and rejects the rest', () => {
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  assert.equal(parseSince('7d', now).toISOString(), '2026-12-01T12:00:00.000Z');
  assert.equal(parseSince('12h', now).toISOString(), '2026-12-08T00:00:00.000Z');
  assert.equal(parseSince('2026-12-01T00:00:00Z').toISOString(), '2026-12-01T00:00:00.000Z');
  assert.throws(() => parseSince('last week'), /--since must be/);
});

/** Fake fetch serving a small site: an index, a plain child and a gzipped child. */
function site(files) {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(url);
    const body = files[url];
    if (body === undefined) return new Response('not found', { status: 404 });
    return new Response(body, { headers: { 'content-type': 'application/xml' } });
  };
  return { fetchImpl, requested };
}

const urlset = (entries) =>
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries
    .map(([loc, lastmod]) => `<url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`)
    .join('')}</urlset>`;

test('collectSitemapUrls follows an index, unzips .gz children, resolves and dedupes URLs', async () => {
  const { fetchImpl, requested } = site({
    'https://example.com/sitemap.xml': `<sitemapindex><sitemap><loc>/pages.xml</loc></sitemap><sitemap><loc>https://example.com/posts.xml.gz</loc></sitemap></sitemapindex>`,
    'https://example.com/pages.xml': urlset([['https://example.com/'], ['/about']]),
    'https://example.com/posts.xml.gz': gzipSync(urlset([['https://example.com/posts/1'], ['https://example.com/about']])),
  });
  const result = await collectSitemapUrls('https://example.com/sitemap.xml', { fetchImpl });
  assert.deepEqual(result.urls, ['https://example.com/', 'https://example.com/about', 'https://example.com/posts/1']);
  assert.deepEqual(requested, [
    'https://example.com/sitemap.xml',
    'https://example.com/pages.xml',
    'https://example.com/posts.xml.gz',
  ]);
  assert.equal(result.sitemaps.length, 3);
});

test('collectSitemapUrls --since keeps recent pages and pages it cannot date', async () => {
  const { fetchImpl } = site({
    'https://example.com/sitemap.xml': urlset([
      ['https://example.com/old', '2026-10-01'],
      ['https://example.com/new', '2026-12-05T09:30:00+05:30'],
      ['https://example.com/undated'],
      ['https://example.com/garbled', 'yesterday-ish'],
    ]),
  });
  const result = await collectSitemapUrls('https://example.com/sitemap.xml', { fetchImpl, since: new Date('2026-12-01') });
  assert.deepEqual(result.urls, ['https://example.com/new', 'https://example.com/undated', 'https://example.com/garbled']);
});

test('collectSitemapUrls stops on HTTP errors and runaway indexes', async () => {
  const { fetchImpl } = site({
    'https://example.com/sitemap.xml': `<sitemapindex>${[1, 2, 3].map((n) => `<sitemap><loc>https://example.com/s${n}.xml</loc></sitemap>`).join('')}</sitemapindex>`,
    'https://example.com/s1.xml': urlset([['https://example.com/1']]),
  });
  await assert.rejects(collectSitemapUrls('https://example.com/sitemap.xml', { fetchImpl }), /s2\.xml: HTTP 404/);
  await assert.rejects(collectSitemapUrls('https://example.com/sitemap.xml', { fetchImpl, maxSitemaps: 2 }), /More than 2 sitemaps/);
});
