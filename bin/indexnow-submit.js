#!/usr/bin/env node
// @ts-check
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  DEFAULT_ENDPOINT,
  buildPayloads,
  collectSitemapUrls,
  isValidKey,
  parseSince,
  parseUrlList,
  submit,
  verifyKeyFile,
} from '../src/index.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `indexnow-submit ${VERSION}
Tell Bing, Yandex, Seznam, Naver and other IndexNow search engines about new or changed pages.

Usage
  indexnow-submit [options] <url> [<url> ...]
  indexnow-submit [options] --sitemap https://example.com/sitemap.xml
  indexnow-submit [options] --file urls.txt
  indexnow-submit --generate-key

Where the URLs come from (mix freely)
  <url> ...                  page URLs
  -f, --file <path>          a text file with one URL per line; "-" reads stdin
  -s, --sitemap <url>        every page in a sitemap or sitemap index (.xml or .xml.gz)
      --since <when>         with --sitemap: only pages whose lastmod is on or after a date
                             (2026-12-01) or within a duration (7d, 12h)

Key
  -k, --key <key>            your IndexNow key (or set INDEXNOW_KEY)
      --key-location <url>   where the key file is, if not https://<host>/<key>.txt
      --generate-key         print a new random key and exit

Options
      --endpoint <url>       default ${DEFAULT_ENDPOINT}
      --dry-run              check everything, send nothing
      --no-verify            don't check the key file before sending
      --json                 print the result as JSON
  -h, --help                 show this help
  -v, --version              show the version

Exit codes: 0 every request accepted, 1 a request was rejected, 2 bad input or setup.
`;

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = {
    /** @type {string[]} */ urls: [],
    /** @type {string[]} */ files: [],
    /** @type {string[]} */ sitemaps: [],
    /** @type {Date | undefined} */ since: undefined,
    key: process.env.INDEXNOW_KEY,
    /** @type {string | undefined} */ keyLocation: undefined,
    endpoint: DEFAULT_ENDPOINT,
    dryRun: false,
    verify: true,
    json: false,
    generateKey: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      case '-f':
      case '--file':
        opts.files.push(value());
        break;
      case '-s':
      case '--sitemap':
        opts.sitemaps.push(value());
        break;
      case '--since':
        opts.since = parseSince(value());
        break;
      case '-k':
      case '--key':
        opts.key = value();
        break;
      case '--key-location':
        opts.keyLocation = value();
        break;
      case '--generate-key':
        opts.generateKey = true;
        break;
      case '--endpoint':
        opts.endpoint = value();
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--no-verify':
        opts.verify = false;
        break;
      case '--json':
        opts.json = true;
        break;
      default:
        if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}`);
        opts.urls.push(arg);
    }
  }
  if (opts.since && opts.sitemaps.length === 0) throw new Error('--since only works with --sitemap');
  return opts;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
/** @param {string} code @returns {(s: string) => string} */
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = paint('31');
const green = paint('32');
const yellow = paint('33');
const bold = paint('1');
const dim = paint('2');
/** @param {number} n @param {string} word */
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/** @param {string} message */
function fail(message) {
  process.stderr.write(`${red('error')} ${message}\n`);
  return 2;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n\nRun indexnow-submit --help for usage.\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (opts.generateKey) {
    const key = randomBytes(16).toString('hex');
    process.stdout.write(
      opts.json
        ? `${JSON.stringify({ key, file: `${key}.txt` })}\n`
        : `${key}\n\nPublish a file named ${key}.txt at the root of your site whose only content is the key,\nthen pass --key ${key} (or set INDEXNOW_KEY).\n`,
    );
    return 0;
  }
  if (opts.urls.length + opts.files.length + opts.sitemaps.length === 0) {
    process.stderr.write(HELP);
    return 2;
  }
  if (!opts.key) return fail('No key. Pass --key, set INDEXNOW_KEY, or run --generate-key to make one.');
  if (!isValidKey(opts.key)) return fail('The key must be 8-128 characters of a-z, A-Z, 0-9 and hyphen.');
  const key = opts.key;
  const log = (/** @type {string} */ line) => {
    if (!opts.json) process.stdout.write(`${line}\n`);
  };

  // 1. Collect the URLs.
  const urls = [...opts.urls];
  try {
    for (const file of opts.files) {
      urls.push(...parseUrlList(file === '-' ? await readStdin() : await readFile(file, 'utf8')));
    }
    for (const sitemap of opts.sitemaps) {
      const found = await collectSitemapUrls(sitemap, { since: opts.since });
      urls.push(...found.urls);
      const children = found.sitemaps.length - 1;
      log(`${dim('sitemap')}  ${sitemap}${children > 0 ? ` (+${plural(children, 'child sitemap')})` : ''}: ${plural(found.urls.length, 'URL')}`);
    }
  } catch (err) {
    return fail(/** @type {Error} */ (err).message);
  }

  let built;
  try {
    built = buildPayloads({ urls, key, keyLocation: opts.keyLocation });
  } catch (err) {
    return fail(/** @type {Error} */ (err).message);
  }
  const { payloads, rejected } = built;
  for (const bad of rejected) log(`${yellow('skipped')}  ${bad} ${dim('(not an http or https URL)')}`);
  if (payloads.length === 0) {
    if (opts.since) {
      const note = `Nothing changed since ${opts.since.toISOString()}: no URLs to submit.`;
      if (opts.json) process.stdout.write(`${JSON.stringify({ submitted: 0, results: [], rejected, note }, null, 2)}\n`);
      else log(note);
      return 0;
    }
    return fail('No URLs to submit.');
  }

  const hosts = [...new Set(payloads.map((p) => p.host))];
  const total = payloads.reduce((n, p) => n + p.urlList.length, 0);
  log(`${bold('indexnow-submit')} ${VERSION} ${dim('·')} ${plural(total, 'URL')} on ${plural(hosts.length, 'host')} ${dim('·')} ${new URL(opts.endpoint).host}`);

  // 2. Make sure each host publishes the key, so the engines don't answer 403 later.
  /** @type {{ host: string, ok: boolean, url: string, reason?: string }[]} */
  const keyChecks = [];
  if (opts.verify) {
    for (const host of hosts) {
      const first = /** @type {typeof payloads[number]} */ (payloads.find((p) => p.host === host));
      const check = await verifyKeyFile({ siteUrl: first.urlList[0], key, keyLocation: opts.keyLocation });
      keyChecks.push({ host, ...check });
      if (check.ok) {
        log(`${green('✔')} key file  ${check.url}`);
      } else {
        process.stderr.write(
          `${red('✖')} key file  ${check.url}: ${check.reason}\n` +
            `  Publish a text file at that address whose only content is your key, then run this again.\n` +
            `  (Use --key-location if it lives elsewhere on the same host, or --no-verify to skip this check.)\n`,
        );
        if (opts.json) process.stdout.write(`${JSON.stringify({ submitted: 0, keyChecks, results: [], rejected }, null, 2)}\n`);
        return 2;
      }
    }
  }

  // 3. Send, or show what would be sent.
  if (opts.dryRun) {
    for (const p of payloads) {
      log(`${yellow('dry run')}  ${p.host}  ${plural(p.urlList.length, 'URL')} would be sent`);
      for (const u of p.urlList.slice(0, 5)) log(`           ${dim(u)}`);
      if (p.urlList.length > 5) log(`           ${dim(`… and ${(p.urlList.length - 5).toLocaleString('en-US')} more`)}`);
    }
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ dryRun: true, endpoint: opts.endpoint, keyChecks, payloads, rejected }, null, 2)}\n`);
    }
    return 0;
  }

  const results = [];
  for (const p of payloads) {
    try {
      const r = await submit(p, { endpoint: opts.endpoint });
      results.push(r);
      log(`${r.ok ? green('✔') : red('✖')} ${p.host}  ${plural(r.urls, 'URL')}  ${r.status} ${r.meaning}`);
    } catch (err) {
      const reason = /** @type {Error} */ (err).message;
      results.push({ host: p.host, urls: p.urlList.length, status: 0, ok: false, meaning: reason });
      log(`${red('✖')} ${p.host}  ${plural(p.urlList.length, 'URL')}  ${reason}`);
    }
  }
  const allOk = results.every((r) => r.ok);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ submitted: allOk ? total : results.filter((r) => r.ok).reduce((n, r) => n + r.urls, 0), endpoint: opts.endpoint, keyChecks, results, rejected }, null, 2)}\n`);
  }
  return allOk ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`${err?.stack ?? err}\n`);
    process.exitCode = 2;
  },
);
