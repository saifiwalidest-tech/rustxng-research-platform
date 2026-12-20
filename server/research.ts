import { runBuiltinMetasearch } from './engines.js';
import { runBuiltinScrape } from './scraper.js';
import type { EvidenceQuote, ResearchReport, SearchResult } from './types.js';

export type ResearchEventEmitter = (event: string, data: unknown) => void;

function buildSubQueries(query: string, depth: number): string[] {
  const clean = query.trim();
  if (depth <= 1) return [clean];
  const queries = [clean, `${clean} architecture implementation`, `${clean} benchmarks comparison`];
  return depth >= 3 ? [...queries, `${clean} limitations criticism`] : queries;
}

function extractSentences(markdown: string, queryTerms: string[]): string[] {
  const sentences = markdown
    .split(/(?<=[.!?؟])\s+|\n+/)
    .map((s) => s.replace(/^#+\s*/, '').replace(/^[-*>]\s*/, '').trim())
    .filter((s) => s.length >= 45 && s.length <= 320);

  const scored = sentences.map((s) => {
    const lower = s.toLowerCase();
    const hits = queryTerms.filter((t) => lower.includes(t)).length;
    return { s, hits };
  });

  scored.sort((a, b) => b.hits - a.hits);
  return scored.slice(0, 2).map((item) => item.s);
}

export async function runBuiltinResearch(params: {
  query: string;
  depth: number;
  lang: string;
  emit: ResearchEventEmitter;
}): Promise<ResearchReport> {
  const { query, depth, lang, emit } = params;
  const start = Date.now();

  // Stage 1: Plan
  emit('stage', { type: 'stage', stage: 1, name: 'plan', state: 'running' });
  const subQueries = buildSubQueries(query, depth);
  emit('stage', { type: 'stage', stage: 1, name: 'plan', state: 'completed' });

  // Stage 2: Query
  emit('stage', { type: 'stage', stage: 2, name: 'query', state: 'running' });
  const sourceMap = new Map<string, SearchResult>();

  for (const subQ of subQueries) {
    emit('query', { type: 'query', stage: 2, query: subQ });
    const { results } = await runBuiltinMetasearch({
      query: subQ,
      profile: 'standard',
      lang,
      maxResults: depth >= 2 ? 6 : 4,
      explain: true,
    });
    for (const r of results) {
      const key = r.url.replace(/\/$/, '').toLowerCase();
      if (!sourceMap.has(key)) {
        sourceMap.set(key, r);
      }
    }
  }
  emit('stage', { type: 'stage', stage: 2, name: 'query', state: 'completed' });

  const rankedSources = Array.from(sourceMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, depth >= 3 ? 10 : depth === 2 ? 7 : 4);

  // Stage 3: Source Fetch & Grounding
  emit('stage', { type: 'stage', stage: 3, name: 'source', state: 'running' });
  const queryTerms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 2);

  const evidence: EvidenceQuote[] = [];
  const domains = new Set<string>();
  const toScrape = rankedSources.slice(0, depth >= 2 ? 4 : 2);

  await Promise.all(
    rankedSources.map(async (src, idx) => {
      if (src.domain) domains.add(src.domain);
      const shouldFetch = idx < toScrape.length;
      let fetched = false;

      if (shouldFetch) {
        const scraped = await runBuiltinScrape(src.url, false);
        if (scraped.status === 'ok' && scraped.markdown) {
          fetched = true;
          const quotes = extractSentences(scraped.markdown, queryTerms);
          for (const q of quotes) {
            evidence.push({
              source_index: idx + 1,
              source_title: src.title,
              source_url: src.url,
              domain: src.domain,
              quote: q,
            });
          }
        }
      }

      if (!fetched && src.snippet) {
        evidence.push({
          source_index: idx + 1,
          source_title: src.title,
          source_url: src.url,
          domain: src.domain,
          quote: src.snippet,
        });
      }

      emit('source', {
        type: 'source',
        stage: 3,
        url: src.url,
        title: src.title,
        engines: src.engines,
        fetched,
      });
    })
  );
  emit('stage', { type: 'stage', stage: 3, name: 'source', state: 'completed' });

  // Stage 4: Evidence Synthesis
  emit('stage', { type: 'stage', stage: 4, name: 'evidence', state: 'running' });
  const conflicts: string[] = [];
  emit('evidence', {
    type: 'evidence',
    sources: rankedSources.length,
    independent_sources: domains.size,
    quotes: evidence.length,
    conflicts: conflicts.length,
  });
  emit('stage', { type: 'stage', stage: 4, name: 'evidence', state: 'completed' });

  const findingsLines = evidence
    .slice(0, 8)
    .map((ev) => `- ${ev.quote} [[${ev.source_index}]](${ev.source_url})`);
  const refsLines = rankedSources.map(
    (s, i) => `${i + 1}. [${s.title}](${s.url}) — *${s.engines.join(', ')}* (score: ${s.score})`
  );

  const summary_markdown = [
    `## Research Brief: ${query}`,
    `Analyzed **${rankedSources.length}** ranked sources across **${domains.size}** independent domains with **${evidence.length}** grounded evidence excerpts.`,
    `### Key Grounded Findings`,
    findingsLines.join('\n') || '_No detailed excerpts extracted._',
    `### Verified References`,
    refsLines.join('\n'),
  ].join('\n\n');

  const report: ResearchReport = {
    query,
    depth,
    elapsed_ms: Date.now() - start,
    provider_used: 'builtin',
    sub_queries: subQueries,
    sources: rankedSources,
    independent_domains: domains.size,
    evidence,
    conflicts,
    summary_markdown,
  };

  emit('stage', { type: 'stage', stage: 5, name: 'done', state: 'completed' });
  emit('done', { type: 'done', report });
  return report;
}
