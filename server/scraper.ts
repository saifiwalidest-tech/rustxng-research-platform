import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import * as cheerio from 'cheerio';
import type { ScrapeResponse } from './types.js';

const SCRAPE_TIMEOUT_MS = 9000;
const MAX_HTML_BYTES = 1_500_000;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    );
  }
  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local/internal hostnames are blocked for safety');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private IP ranges are blocked');
  } else {
    const resolved = await dns.lookup(host, { all: true });
    if (resolved.length === 0) throw new Error('Could not resolve hostname');
    for (const addr of resolved) {
      if (isPrivateIp(addr.address)) {
        throw new Error('Resolved IP is in a private/non-public range');
      }
    }
  }
  return parsed;
}

function htmlToMarkdown($: cheerio.CheerioAPI): string {
  $('script, style, noscript, svg, iframe, nav, footer, aside').remove();
  const root = $('article').first().length
    ? $('article').first()
    : $('main').first().length
      ? $('main').first()
      : $('body');

  const lines: string[] = [];
  root.find('h1, h2, h3, h4, p, li, pre, blockquote').each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text || text.length < 3) return;
    if (tag === 'h1') lines.push(`\n# ${text}\n`);
    else if (tag === 'h2') lines.push(`\n## ${text}\n`);
    else if (tag === 'h3' || tag === 'h4') lines.push(`\n### ${text}\n`);
    else if (tag === 'li') lines.push(`- ${text}`);
    else if (tag === 'blockquote') lines.push(`> ${text}`);
    else if (tag === 'pre') lines.push(`\n\`\`\`\n${$(el).text().trim()}\n\`\`\`\n`);
    else lines.push(text);
  });

  const joined = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (joined.length > 0) return joined.slice(0, 18000);
  return root.text().replace(/\s+/g, ' ').trim().slice(0, 18000);
}

export async function runBuiltinScrape(
  rawUrl: string,
  includeFingerprint = true
): Promise<ScrapeResponse> {
  const start = Date.now();
  try {
    const safeUrl = await assertSafePublicUrl(rawUrl);
    const res = await fetch(safeUrl.toString(), {
      headers: {
        'User-Agent': 'RustXNG-Studio/1.0 (+https://github.com/RustXNG/RustXNG)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(SCRAPE_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`Target returned HTTP ${res.status}`);
    }

    // Validate final redirected URL too
    if (res.url) {
      await assertSafePublicUrl(res.url);
    }

    const contentType = res.headers.get('content-type') ?? '';
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_HTML_BYTES) {
      throw new Error('Response exceeded 1.5 MB safety limit');
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);

    if (!contentType.includes('html')) {
      const words = text.split(/\s+/).filter(Boolean).length;
      const fingerprint = includeFingerprint
        ? crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
        : undefined;
      return {
        url: res.url || safeUrl.toString(),
        status: 'ok',
        provider_used: 'builtin',
        elapsed_ms: Date.now() - start,
        title: safeUrl.pathname.split('/').pop() || safeUrl.hostname,
        markdown: text.slice(0, 18000),
        links: [],
        word_count: words,
        fingerprint,
      };
    }

    const $ = cheerio.load(text);
    const title =
      $('title').first().text().trim() ||
      $('meta[property="og:title"]').attr('content')?.trim() ||
      safeUrl.hostname;
    const description =
      $('meta[name="description"]').attr('content')?.trim() ||
      $('meta[property="og:description"]').attr('content')?.trim();

    const linksSet = new Set<string>();
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
      try {
        const abs = new URL(href, res.url || safeUrl.toString()).toString();
        if (abs.startsWith('http://') || abs.startsWith('https://')) {
          linksSet.add(abs);
        }
      } catch {
        // ignore invalid href
      }
    });

    const markdown = htmlToMarkdown($);
    const word_count = markdown.split(/\s+/).filter(Boolean).length;
    const fingerprint = includeFingerprint
      ? crypto.createHash('sha256').update(markdown).digest('hex').slice(0, 16)
      : undefined;

    return {
      url: res.url || safeUrl.toString(),
      status: 'ok',
      provider_used: 'builtin',
      elapsed_ms: Date.now() - start,
      title,
      description,
      markdown,
      links: Array.from(linksSet).slice(0, 60),
      word_count,
      fingerprint,
    };
  } catch (err) {
    return {
      url: rawUrl,
      status: 'error',
      provider_used: 'builtin',
      elapsed_ms: Date.now() - start,
      title: rawUrl,
      error: err instanceof Error ? err.message : 'Scrape failed',
    };
  }
}
