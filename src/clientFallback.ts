import type {
  ResearchReport,
  SearchProfile,
  SearchResponse,
  SearchResult,
} from '../server/types';

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export async function runBrowserMetasearch(
  query: string,
  profile: SearchProfile,
  lang: 'ar' | 'en',
  maxResults = 12
): Promise<SearchResponse> {
  const start = Date.now();
  const wikiLang = lang === 'ar' ? 'ar' : 'en';
  const results: SearchResult[] = [];
  const enginesQueried: string[] = [];

  const tasks: Array<Promise<void>> = [];

  if (profile === 'standard' || profile === 'academic' || profile === 'clean') {
    enginesQueried.push(`wikipedia_${wikiLang}`);
    tasks.push(
      fetch(
        `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
          query
        )}&srlimit=5&utf8=&format=json&origin=*`
      )
        .then((r) => r.json())
        .then((d: { query?: { search?: Array<{ title: string; snippet: string; timestamp?: string }> } }) => {
          (d.query?.search ?? []).forEach((item, idx) => {
            const url = `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(
              item.title.replace(/ /g, '_')
            )}`;
            results.push({
              title: item.title,
              url,
              snippet: item.snippet.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
              engines: [`wikipedia_${wikiLang}`],
              score: Number((10 / (idx + 1.5) + 2.5).toFixed(2)),
              published_at: item.timestamp?.slice(0, 10),
              domain: `${wikiLang}.wikipedia.org`,
            });
          });
        })
        .catch(() => {})
    );
  }

  if (profile === 'standard' || profile === 'academic') {
    enginesQueried.push('openalex');
    tasks.push(
      fetch(`https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=5`)
        .then((r) => r.json())
        .then(
          (d: {
            results?: Array<{
              id: string;
              title?: string;
              doi?: string;
              publication_year?: number;
              cited_by_count?: number;
              primary_location?: { landing_page_url?: string };
            }>;
          }) => {
            (d.results ?? []).forEach((w, idx) => {
              if (!w.title) return;
              const url = w.primary_location?.landing_page_url || w.doi || w.id;
              results.push({
                title: w.title,
                url,
                snippet: `Academic work (${w.publication_year ?? 'n.d.'}) · ${w.cited_by_count ?? 0} citations`,
                engines: ['openalex'],
                score: Number((10 / (idx + 1.5) + 2.2).toFixed(2)),
                published_at: w.publication_year ? String(w.publication_year) : undefined,
                domain: extractDomain(url),
              });
            });
          }
        )
        .catch(() => {})
    );
  }

  if (profile === 'standard' || profile === 'code') {
    enginesQueried.push('github', 'hackernews');
    tasks.push(
      fetch(
        `https://api.github.com/search/repositories?q=${encodeURIComponent(
          query
        )}&sort=stars&order=desc&per_page=5`
      )
        .then((r) => r.json())
        .then(
          (d: {
            items?: Array<{
              full_name: string;
              html_url: string;
              description?: string;
              stargazers_count: number;
              language?: string;
              updated_at?: string;
            }>;
          }) => {
            (d.items ?? []).forEach((repo, idx) => {
              results.push({
                title: `${repo.full_name} (${repo.stargazers_count.toLocaleString()} ★)`,
                url: repo.html_url,
                snippet: `${repo.description ?? ''} ${repo.language ? `· ${repo.language}` : ''}`.trim(),
                engines: ['github'],
                score: Number((10 / (idx + 1.5) + 2.1).toFixed(2)),
                published_at: repo.updated_at?.slice(0, 10),
                domain: 'github.com',
              });
            });
          }
        )
        .catch(() => {}),
      fetch(
        `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
          query
        )}&tags=story&hitsPerPage=5`
      )
        .then((r) => r.json())
        .then(
          (d: {
            hits?: Array<{
              title?: string;
              url?: string;
              objectID: string;
              points?: number;
              num_comments?: number;
              created_at?: string;
            }>;
          }) => {
            (d.hits ?? []).forEach((h, idx) => {
              if (!h.title) return;
              const url = h.url || `https://news.ycombinator.com/item?id=${h.objectID}`;
              results.push({
                title: h.title,
                url,
                snippet: `Hacker News · ${h.points ?? 0} points · ${h.num_comments ?? 0} comments`,
                engines: ['hackernews'],
                score: Number((10 / (idx + 1.5) + 1.5).toFixed(2)),
                published_at: h.created_at?.slice(0, 10),
                domain: extractDomain(url),
              });
            });
          }
        )
        .catch(() => {})
    );
  }

  await Promise.all(tasks);
  results.sort((a, b) => b.score - a.score);

  return {
    query,
    profile,
    provider_used: 'builtin',
    elapsed_ms: Date.now() - start,
    total_results: Math.min(maxResults, results.length),
    engines_queried: enginesQueried,
    results: results.slice(0, maxResults),
  };
}

export async function runBrowserResearch(
  query: string,
  depth: number,
  lang: 'ar' | 'en'
): Promise<ResearchReport> {
  const start = Date.now();
  const res = await runBrowserMetasearch(query, 'standard', lang, depth >= 2 ? 8 : 5);
  const domains = new Set(res.results.map((r) => r.domain).filter(Boolean));
  const evidence = res.results.map((r, i) => ({
    source_index: i + 1,
    source_title: r.title,
    source_url: r.url,
    domain: r.domain,
    quote: r.snippet,
  }));

  const findings = evidence
    .map((ev) => `- ${ev.quote} [[${ev.source_index}]](${ev.source_url})`)
    .join('\n');
  const refs = res.results
    .map((s, i) => `${i + 1}. [${s.title}](${s.url}) — *${s.engines.join(', ')}* (score: ${s.score})`)
    .join('\n');

  const summary_markdown = [
    `## Research Brief: ${query}`,
    `Analyzed **${res.results.length}** sources across **${domains.size}** independent domains.`,
    `### Key Findings`,
    findings || '_No snippets available._',
    `### References`,
    refs,
  ].join('\n\n');

  return {
    query,
    depth,
    elapsed_ms: Date.now() - start,
    provider_used: 'builtin',
    sub_queries: [query],
    sources: res.results,
    independent_domains: domains.size,
    evidence,
    conflicts: [],
    summary_markdown,
  };
}
