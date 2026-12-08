# indexnow-submit

[![CI](https://github.com/megdevsols/indexnow-submit/actions/workflows/ci.yml/badge.svg)](https://github.com/megdevsols/indexnow-submit/actions/workflows/ci.yml)
![zero dependencies](https://img.shields.io/badge/dependencies-0-8b5cf6)
![node](https://img.shields.io/badge/node-%3E%3D20-06b6d4)
[![license: MIT](https://img.shields.io/badge/license-MIT-ec4899)](LICENSE)

**Tell Bing and other search engines about new and changed pages, in one command.**

[IndexNow](https://www.indexnow.org) is the open protocol that Bing, Yandex, Naver, Seznam and other search engines use to hear about changes straight from your site instead of waiting for the next crawl. One request to `api.indexnow.org` is shared with all of them.

`indexnow-submit` sends a page, a list or a whole sitemap. It checks your key file first, so you don't get a 403 later. It splits big sites into requests of 10,000 URLs, and it tells you what each answer means.

> Google doesn't use IndexNow. For Google, keep your sitemap in Search Console.

## Quick start

**1. Make a key and publish it.**

```sh
npx github:megdevsols/indexnow-submit --generate-key
```

Save the key it prints in a file named `<key>.txt` at the root of your site (for example `public/<key>.txt`), with the key as its only content, and deploy.

**2. Send your pages.**

```sh
export INDEXNOW_KEY=<your key>

# every page in your sitemap (sitemap indexes and .xml.gz work too)
npx github:megdevsols/indexnow-submit --sitemap https://example.com/sitemap.xml

# only pages whose lastmod is in the last day
npx github:megdevsols/indexnow-submit --sitemap https://example.com/sitemap.xml --since 1d

# a few pages by hand
npx github:megdevsols/indexnow-submit https://example.com/pricing https://example.com/blog/launch
```

Example output:

```text
sitemap  https://example.com/sitemap.xml (+2 child sitemaps): 1,284 URLs
indexnow-submit 0.1.0 · 1,284 URLs on 1 host · api.indexnow.org
✔ key file  https://example.com/4f9c0d2e8b7a4c1e9d3f6a5b2c8e1d07.txt
✔ example.com  1,284 URLs  202 Accepted: the URLs were received and the key will be checked
```

## Options

| Option | What it does |
|---|---|
| `<url> ...` | Page URLs to submit. |
| `-f, --file <path>` | A text file with one URL per line (`#` starts a comment). `-` reads stdin. |
| `-s, --sitemap <url>` | Every page in a sitemap or sitemap index, gzipped or not. Repeatable. |
| `--since <when>` | With `--sitemap`: only pages whose `lastmod` is on or after a date (`2026-12-01`) or within a duration (`7d`, `12h`). Pages without a `lastmod` are kept. |
| `-k, --key <key>` | Your key. Or set `INDEXNOW_KEY`. |
| `--key-location <url>` | Where the key file is, if it isn't `https://<host>/<key>.txt`. It must be on the same host. |
| `--generate-key` | Print a new random key and exit. |
| `--endpoint <url>` | Send somewhere else, for example `https://www.bing.com/indexnow`. |
| `--dry-run` | Collect, check the key file, show what would be sent, send nothing. |
| `--no-verify` | Skip the key-file check. |
| `--json` | Machine-readable output. |

Exit codes: `0` every request accepted, `1` a request was rejected, `2` bad input or setup (no key, key file missing, sitemap unreachable).

## What the answers mean

| Status | Meaning |
|---|---|
| `200` | OK: the URLs were submitted. |
| `202` | Accepted: the URLs were received and the key will be checked. |
| `400` | Bad request: the request format is invalid. |
| `403` | The key is not valid: the key file is missing, or its content doesn't match. |
| `422` | The URLs don't belong to the host, or the key doesn't match the protocol. |
| `429` | Too many requests: you're submitting too often. |

## Run it after every deploy

```yaml
# .github/workflows/deploy.yml, after your deploy step
- name: Tell search engines what changed
  run: npx --yes github:megdevsols/indexnow-submit --sitemap https://example.com/sitemap.xml --since 2d
  env:
    INDEXNOW_KEY: ${{ vars.INDEXNOW_KEY }}
```

The key isn't a secret (anyone can read your key file), so a repository variable is fine.

## Use it from code

```sh
npm install github:megdevsols/indexnow-submit
```

```js
import { buildPayloads, collectSitemapUrls, submit } from 'indexnow-submit';

const { urls } = await collectSitemapUrls('https://example.com/sitemap.xml', {
  since: new Date(Date.now() - 24 * 60 * 60 * 1000),
});
const { payloads } = buildPayloads({ urls, key: process.env.INDEXNOW_KEY });
for (const payload of payloads) console.log(await submit(payload));
```

## Good to know

- Send pages that are new, changed or deleted. Resubmitting a whole unchanged site every day can earn you a `429`.
- Deleted pages count too: submit the URL and the engine will see the 404 or 410.
- Each host gets its own request and needs its own key file.
- Zero dependencies. Node 20 or newer.

## License

[MIT](LICENSE) © 2026 [meggi dev](https://meggi-dev.github.io)
