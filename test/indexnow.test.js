import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ENDPOINT,
  buildPayloads,
  groupByHost,
  isValidKey,
  parseUrlList,
  submit,
  verifyKeyFile,
} from '../src/index.js';

const KEY = '0123456789abcdef0123456789abcdef';

test('isValidKey follows the protocol: 8-128 of a-z, A-Z, 0-9 and hyphen', () => {
  assert.ok(isValidKey(KEY));
  assert.ok(isValidKey('abcd-1234'));
  assert.ok(!isValidKey('short'));
  assert.ok(!isValidKey('has_underscore'));
  assert.ok(!isValidKey('a'.repeat(129)));
});

test('parseUrlList skips blank lines and comments, and handles CRLF', () => {
  const text = ['# pages', 'https://example.com/a', '', '  https://example.com/b  ', '# end'].join('\r\n');
  assert.deepEqual(parseUrlList(text), ['https://example.com/a', 'https://example.com/b']);
});

test('groupByHost groups, dedupes, drops fragments and rejects non-web URLs', () => {
  const { byHost, rejected } = groupByHost([
    'https://example.com/a',
    'https://example.com/a#top',
    'https://blog.example.com/post',
    'ftp://example.com/file',
    'not a url',
    '   ',
  ]);
  assert.deepEqual(Object.fromEntries(byHost), {
    'example.com': ['https://example.com/a'],
    'blog.example.com': ['https://blog.example.com/post'],
  });
  assert.deepEqual(rejected, ['ftp://example.com/file', 'not a url']);
});

test('buildPayloads makes one request per host and splits big lists', () => {
  const urls = ['https://a.test/1', 'https://a.test/2', 'https://a.test/3', 'https://a.test/4', 'https://a.test/5', 'https://b.test/1'];
  const { payloads } = buildPayloads({ urls, key: KEY, chunkSize: 2 });
  assert.deepEqual(
    payloads.map((p) => [p.host, p.urlList.length]),
    [['a.test', 2], ['a.test', 2], ['a.test', 1], ['b.test', 1]],
  );
  assert.ok(payloads.every((p) => p.key === KEY && !('keyLocation' in p)));
});

test('buildPayloads adds keyLocation and refuses a key file on another host', () => {
  const keyLocation = `https://a.test/keys/${KEY}.txt`;
  const { payloads } = buildPayloads({ urls: ['https://a.test/1'], key: KEY, keyLocation });
  assert.equal(payloads[0].keyLocation, keyLocation);
  assert.throws(() => buildPayloads({ urls: ['https://b.test/1'], key: KEY, keyLocation }), /same host/);
  assert.throws(() => buildPayloads({ urls: ['https://a.test/1'], key: 'bad key' }), /8-128 characters/);
});

const respond = (status, body = '') => async (url) => {
  respond.lastUrl = url;
  return new Response(body, { status });
};

test('verifyKeyFile finds the key at the site root, also over http and on a port', async () => {
  const ok = await verifyKeyFile({ siteUrl: 'http://127.0.0.1:8080/blog/post', key: KEY, fetchImpl: respond(200, `${String.fromCharCode(0xfeff)}${KEY}\n`) });
  assert.deepEqual(ok, { ok: true, url: `http://127.0.0.1:8080/${KEY}.txt` });
});

test('verifyKeyFile explains what is wrong', async () => {
  const siteUrl = 'https://example.com/';
  assert.deepEqual(await verifyKeyFile({ siteUrl, key: KEY, fetchImpl: respond(404) }), {
    ok: false,
    url: `https://example.com/${KEY}.txt`,
    reason: 'HTTP 404',
  });
  const wrong = await verifyKeyFile({ siteUrl, key: KEY, fetchImpl: respond(200, 'something else') });
  assert.equal(wrong.reason, 'the file does not contain exactly the key');
  const offline = await verifyKeyFile({
    siteUrl,
    key: KEY,
    keyLocation: `https://example.com/k/${KEY}.txt`,
    fetchImpl: async () => {
      throw new Error('getaddrinfo ENOTFOUND example.com');
    },
  });
  assert.deepEqual(offline, { ok: false, url: `https://example.com/k/${KEY}.txt`, reason: 'getaddrinfo ENOTFOUND example.com' });
});

test('submit posts JSON to the endpoint and explains the answer', async () => {
  const payload = { host: 'example.com', key: KEY, urlList: ['https://example.com/a', 'https://example.com/b'] };
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(null, { status: 202 });
  };
  const accepted = await submit(payload, { fetchImpl });
  assert.equal(seen.url, DEFAULT_ENDPOINT);
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers['content-type'], 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(seen.init.body), payload);
  assert.deepEqual(accepted, {
    host: 'example.com',
    urls: 2,
    status: 202,
    ok: true,
    meaning: 'Accepted: the URLs were received and the key will be checked',
  });

  const forbidden = await submit(payload, { fetchImpl: respond(403) });
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.meaning, /key is not valid/);
  const odd = await submit(payload, { fetchImpl: respond(503) });
  assert.equal(odd.ok, false);
  assert.match(odd.meaning, /Unexpected response \(503/);
});
