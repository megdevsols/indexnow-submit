import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/indexnow-submit.js', import.meta.url));
const KEY = 'abcdef0123456789abcdef0123456789';

/**
 * One local server plays both parts: the website (key file + sitemap) and the IndexNow endpoint.
 * Nothing in these tests talks to a real search engine.
 */
let server;
let base;
let posts = [];
let endpointStatus = 202;

before(async () => {
  server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/indexnow') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        posts.push(JSON.parse(body));
        res.writeHead(endpointStatus).end();
      });
      return;
    }
    if (req.url === `/${KEY}.txt`) return res.writeHead(200, { 'content-type': 'text/plain' }).end(KEY);
    if (req.url === '/sitemap.xml') {
      const urls = ['/', '/about', '/blog/hello'].map((p) => `<url><loc>${base}${p}</loc></url>`).join('');
      return res.writeHead(200, { 'content-type': 'application/xml' }).end(`<urlset>${urls}</urlset>`);
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  posts = [];
  endpointStatus = 202;
});

/** @returns {Promise<{ code: number, stdout: string, stderr: string }>} */
function run(args, input) {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.INDEXNOW_KEY;
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [bin, ...args], { env }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

const endpoint = () => ['--endpoint', `${base}/indexnow`];

test('submits every page of a sitemap after checking the key file', async () => {
  const r = await run(['--key', KEY, ...endpoint(), '--sitemap', `${base}/sitemap.xml`]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /3 URLs on 1 host/);
  assert.match(r.stdout, /✔ key file/);
  assert.match(r.stdout, /202 Accepted/);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0], {
    host: new URL(base).host,
    key: KEY,
    urlList: [`${base}/`, `${base}/about`, `${base}/blog/hello`],
  });
});

test('--dry-run checks everything and sends nothing', async () => {
  const r = await run(['--key', KEY, ...endpoint(), '--dry-run', `${base}/a`, `${base}/b`]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /2 URLs would be sent/);
  assert.equal(posts.length, 0);
});

test('a missing or wrong key file stops before sending', async () => {
  const other = 'ffffffffffffffffffffffffffffffff';
  const r = await run(['--key', other, ...endpoint(), `${base}/a`]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /key file .*HTTP 404/);
  assert.match(r.stderr, /Publish a text file/);
  assert.equal(posts.length, 0);
});

test('a rejected request exits with 1 and says why', async () => {
  endpointStatus = 403;
  const r = await run(['--key', KEY, ...endpoint(), '--no-verify', `${base}/a`]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /403 Forbidden: the key is not valid/);
  assert.equal(posts.length, 1);
});

test('--json reports the results', async () => {
  const r = await run(['--key', KEY, ...endpoint(), '--json', `${base}/a`, 'mailto:hi@example.com']);
  assert.equal(r.code, 0, r.stderr);
  const json = JSON.parse(r.stdout);
  assert.equal(json.submitted, 1);
  assert.deepEqual(json.rejected, ['mailto:hi@example.com']);
  assert.equal(json.results[0].status, 202);
  assert.equal(json.keyChecks[0].ok, true);
});

test('reads URLs from stdin, and explains a missing key', async () => {
  const list = `# changed today\n${base}/x\n${base}/y\n`;
  const ok = await run(['--key', KEY, ...endpoint(), '--dry-run', '--no-verify', '--file', '-'], list);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /2 URLs on 1 host/);

  const noKey = await run([`${base}/x`]);
  assert.equal(noKey.code, 2);
  assert.match(noKey.stderr, /No key/);
});

test('bad arguments exit with 2', async () => {
  assert.equal((await run(['--since', '7d', `${base}/x`, '--key', KEY])).code, 2);
  assert.equal((await run(['--wat'])).code, 2);
  assert.equal((await run([])).code, 2);
});

test('--generate-key prints a valid key and the file to publish', async () => {
  const r = await run(['--generate-key']);
  assert.equal(r.code, 0);
  const key = r.stdout.split('\n')[0];
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.match(r.stdout, new RegExp(`${key}\\.txt`));
});
