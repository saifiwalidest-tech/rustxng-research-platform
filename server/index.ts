import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { runBuiltinMetasearch } from './engines.js';
import { runBuiltinResearch } from './research.js';
import { runBuiltinScrape } from './scraper.js';
import type { BackendMode, ScrapeResponse, SearchProfile, SearchResponse, SearchResult } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3001;
const DEFAULT_RUSTXNG_URL = process.env.RUSTXNG_URL || 'http://127.0.0.1:29483';

function normalizeBaseUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

async function checkRustXngHealth(baseUrl: string): Promise<{ ok: boolean; latency_ms?: number; error?: string }> {
  const start = Date.now();
  try {
    const res = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, latency_ms: Date.now() - start };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unreachable' };
  }
}

function resultsToCsv(results: SearchResult[]): string {
  const escape = (v: string | number | undefined) =>
    `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['title', 'url', 'engines', 'score', 'domain', 'snippet'].join(',');
  const rows = results.map((r) =>
    [
      escape(r.title),
      escape(r.url),
      escape(r.engines.join(';')),
      escape(r.score),
      escape(r.domain),
      escape(r.snippet),
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

app.get('/api/health', async (req, res) => {
  const rustxngUrl = normalizeBaseUrl(String(req.query.rustxngUrl ?? DEFAULT_RUSTXNG_URL));
  const rustxng = rustxngUrl ? await checkRustXngHealth(rustxngUrl) : { ok: false, error: 'Invalid URL' };
  res.json({
    status: 'ok',
    builtin: 'ready',
    rustxng_url: rustxngUrl,
    rustxng,
  });
});

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.status(400).json({ error: 'Missing query parameter q' });
    return;
  }

  const mode = (String(req.query.mode ?? 'auto') as BackendMode);
  const profile = (String(req.query.profile ?? 'standard') as SearchProfile);
  const lang = String(req.query.lang ?? 'en');
  const maxResults = Math.min(25, Math.max(1, Number(req.query.max_results) || 12));
  const explain = String(req.query.explain ?? '1') !== '0';
  const format = String(req.query.format ?? 'json');
  const enginesParam = String(req.query.engines ?? '').trim();
  const selectedEngines = enginesParam ? enginesParam.split(',').map((e) => e.trim()).filter(Boolean) : undefined;
  const rustxngUrl = normalizeBaseUrl(String(req.query.rustxngUrl ?? DEFAULT_RUSTXNG_URL));

  const start = Date.now();
  let fallbackReason: string | undefined;

  if ((mode === 'rustxng' || mode === 'auto') && rustxngUrl) {
    try {
      const target = new URL(`${rustxngUrl}/search`);
      target.searchParams.set('q', q);
      target.searchParams.set('format', 'json');
      target.searchParams.set('max_results', String(maxResults));
      if (lang) target.searchParams.set('language', lang);
      if (explain) target.searchParams.set('explain', 'true');

      const upstream = await fetch(target.toString(), { signal: AbortSignal.timeout(5000) });
      if (!upstream.ok) throw new Error(`RustXNG returned HTTP ${upstream.status}`);
      const raw = (await upstream.json()) as { results?: Array<Record<string, unknown>> };

      const results: SearchResult[] = (raw.results ?? []).map((item) => {
        const url = String(item.url ?? '');
        let domain = '';
        try {
          domain = new URL(url).hostname.replace(/^www\./, '');
        } catch {
          domain = '';
        }
        return {
          title: String(item.title ?? url),
          url,
          snippet: String(item.content ?? item.snippet ?? ''),
          engines: Array.isArray(item.engines) ? item.engines.map(String) : ['rustxng'],
          score: Number(item.score ?? 0),
          domain,
        };
      });

      if (format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="rustxng-results.csv"');
        res.send(resultsToCsv(results));
        return;
      }

      const payload: SearchResponse = {
        query: q,
        profile,
        provider_used: 'rustxng',
        elapsed_ms: Date.now() - start,
        total_results: results.length,
        engines_queried: ['rustxng'],
        results,
      };
      res.json(payload);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'RustXNG unreachable';
      if (mode === 'rustxng') {
        res.status(502).json({ error: `RustXNG mode failed: ${msg}` });
        return;
      }
      fallbackReason = msg;
    }
  }

  const { results, engines_queried } = await runBuiltinMetasearch({
    query: q,
    profile,
    lang,
    selectedEngines,
    maxResults,
    explain,
  });

  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="rustxng-results.csv"');
    res.send(resultsToCsv(results));
    return;
  }

  const payload: SearchResponse = {
    query: q,
    profile,
    provider_used: 'builtin',
    fallback_reason: fallbackReason,
    elapsed_ms: Date.now() - start,
    total_results: results.length,
    engines_queried,
    results,
  };
  res.json(payload);
});

app.get('/api/scrape', async (req, res) => {
  const url = String(req.query.url ?? '').trim();
  if (!url) {
    res.status(400).json({ error: 'Missing query parameter url' });
    return;
  }
  const mode = (String(req.query.mode ?? 'auto') as BackendMode);
  const includeFingerprint = String(req.query.include_fingerprint ?? '1') !== '0';
  const rustxngUrl = normalizeBaseUrl(String(req.query.rustxngUrl ?? DEFAULT_RUSTXNG_URL));

  if ((mode === 'rustxng' || mode === 'auto') && rustxngUrl) {
    try {
      const target = new URL(`${rustxngUrl}/scrape`);
      target.searchParams.set('url', url);
      target.searchParams.set('formats', 'markdown,links');
      if (includeFingerprint) target.searchParams.set('include_fingerprint', '1');

      const upstream = await fetch(target.toString(), { signal: AbortSignal.timeout(7000) });
      if (!upstream.ok) throw new Error(`RustXNG returned HTTP ${upstream.status}`);
      const raw = (await upstream.json()) as Record<string, unknown>;
      const markdown = String(raw.markdown ?? '');
      const response: ScrapeResponse = {
        url: String(raw.url ?? url),
        status: raw.status === 'error' ? 'error' : 'ok',
        provider_used: 'rustxng',
        elapsed_ms: Number(raw.elapsed_ms ?? 0),
        title: String(raw.title ?? url),
        markdown,
        links: Array.isArray(raw.links) ? raw.links.map(String) : [],
        word_count: markdown.split(/\s+/).filter(Boolean).length,
        fingerprint: raw.fingerprint ? String(raw.fingerprint) : undefined,
      };
      res.json(response);
      return;
    } catch (err) {
      if (mode === 'rustxng') {
        res.status(502).json({ error: err instanceof Error ? err.message : 'RustXNG scrape failed' });
        return;
      }
    }
  }

  const scraped = await runBuiltinScrape(url, includeFingerprint);
  res.json(scraped);
});

app.get('/api/research', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.status(400).json({ error: 'Missing query parameter q' });
    return;
  }

  const depth = Math.min(3, Math.max(1, Number(req.query.depth) || 2));
  const lang = String(req.query.lang ?? 'en');
  const mode = (String(req.query.mode ?? 'auto') as BackendMode);
  const rustxngUrl = normalizeBaseUrl(String(req.query.rustxngUrl ?? DEFAULT_RUSTXNG_URL));

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const emit = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if ((mode === 'rustxng' || mode === 'auto') && rustxngUrl) {
    try {
      const target = new URL(`${rustxngUrl}/research`);
      target.searchParams.set('q', q);
      target.searchParams.set('depth', String(depth));
      target.searchParams.set('stream', 'true');

      const upstream = await fetch(target.toString(), { signal: AbortSignal.timeout(20000) });
      if (!upstream.ok || !upstream.body) throw new Error(`RustXNG returned HTTP ${upstream.status}`);
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(decoder.decode(value, { stream: true }));
      }
      res.end();
      return;
    } catch (err) {
      if (mode === 'rustxng') {
        emit('error', { error: err instanceof Error ? err.message : 'RustXNG research failed' });
        res.end();
        return;
      }
      emit('notice', { fallback: true, reason: err instanceof Error ? err.message : 'RustXNG unavailable' });
    }
  }

  try {
    await runBuiltinResearch({ query: q, depth, lang, emit });
  } catch (err) {
    emit('error', { error: err instanceof Error ? err.message : 'Research failed' });
  } finally {
    res.end();
  }
});

// Serve built frontend in production
const distDir = path.resolve(__dirname, '../dist');
app.use(express.static(distDir));
app.get('/{*splat}', (_req, res, next) => {
  res.sendFile(path.join(distDir, 'index.html'), (err) => {
    if (err) next();
  });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`RustXNG Studio API listening on http://127.0.0.1:${PORT}`);
});
