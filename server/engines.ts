import * as cheerio from 'cheerio';
import type { SearchProfile, SearchResult } from './types.js';

interface RawHit {
  title: string;
  url: string;
  snippet: string;
  engine: string;
  rank: number;
  published_at?: string;
  authority?: number;
}

const FETCH_TIMEOUT_MS = 7500;

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'RustXNG-Studio/1.0 (+https://github.com/RustXNG/RustXNG)',
      Accept: 'application/json',
      ...headers,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return (await res.json()) as T;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'RustXNG-Studio/1.0 (+https://github.com/RustXNG/RustXNG)',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return await res.text();
}

function cleanSnippet(text: string, maxLen = 420): string {
  const normalized = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized;
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

async function searchWikipedia(query: string, lang: string): Promise<RawHit[]> {
  const wikiLang = lang === 'ar' ? 'ar' : 'en';
  const endpoint = `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&srlimit=6&utf8=&format=json`;
  const data = await fetchJson<{
    query?: { search?: Array<{ title: string; snippet: string; timestamp?: string }> };
  }>(endpoint);

  return (data.query?.search ?? []).map((item, idx) => ({
    title: item.title,
    url: `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`,
    snippet: cleanSnippet(item.snippet),
    engine: `wikipedia_${wikiLang}`,
    rank: idx + 1,
    published_at: item.timestamp,
    authority: 1.5,
  }));
}

async function searchOpenAlex(query: string): Promise<RawHit[]> {
  const endpoint = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=6`;
  const data = await fetchJson<{
    results?: Array<{
      id: string;
      title?: string;
      doi?: string;
      publication_year?: number;
      cited_by_count?: number;
      primary_location?: { landing_page_url?: string };
      abstract_inverted_index?: Record<string, number[]>;
    }>;
  }>(endpoint);

  return (data.results ?? [])
    .filter((w) => w.title)
    .map((work, idx) => {
      let abstractText = '';
      if (work.abstract_inverted_index) {
        const pairs: Array<[number, string]> = [];
        for (const [word, positions] of Object.entries(work.abstract_inverted_index)) {
          for (const pos of positions) pairs.push([pos, word]);
        }
        pairs.sort((a, b) => a[0] - b[0]);
        abstractText = pairs.slice(0, 55).map((p) => p[1]).join(' ');
      }
      const url = work.primary_location?.landing_page_url || work.doi || work.id;
      const cites = work.cited_by_count ?? 0;
      return {
        title: work.title ?? 'Untitled Paper',
        url,
        snippet: cleanSnippet(
          abstractText || `Academic work (${work.publication_year ?? 'n.d.'}) · ${cites} citations`
        ),
        engine: 'openalex',
        rank: idx + 1,
        published_at: work.publication_year ? String(work.publication_year) : undefined,
        authority: cites > 50 ? 2.2 : 1.4,
      };
    });
}

async function searchArxiv(query: string): Promise<RawHit[]> {
  const endpoint = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(
    query
  )}&start=0&max_results=5`;
  const xml = await fetchText(endpoint);
  const $ = cheerio.load(xml, { xmlMode: true });
  const hits: RawHit[] = [];

  $('entry').each((idx, el) => {
    const title = $(el).find('title').first().text().replace(/\s+/g, ' ').trim();
    const url = $(el).find('id').first().text().trim();
    const summary = $(el).find('summary').first().text();
    const published = $(el).find('published').first().text().slice(0, 10);
    if (title && url) {
      hits.push({
        title,
        url,
        snippet: cleanSnippet(summary),
        engine: 'arxiv',
        rank: idx + 1,
        published_at: published,
        authority: 1.7,
      });
    }
  });
  return hits;
}

async function searchGitHub(query: string): Promise<RawHit[]> {
  const endpoint = `https://api.github.com/search/repositories?q=${encodeURIComponent(
    query
  )}&sort=stars&order=desc&per_page=5`;
  const data = await fetchJson<{
    items?: Array<{
      full_name: string;
      html_url: string;
      description?: string;
      stargazers_count: number;
      language?: string;
      updated_at?: string;
    }>;
  }>(endpoint, { Accept: 'application/vnd.github+json' });

  return (data.items ?? []).map((repo, idx) => ({
    title: `${repo.full_name} (${repo.stargazers_count.toLocaleString()} ★)`,
    url: repo.html_url,
    snippet: cleanSnippet(
      `${repo.description ?? 'No description'} ${repo.language ? `· ${repo.language}` : ''}`
    ),
    engine: 'github',
    rank: idx + 1,
    published_at: repo.updated_at?.slice(0, 10),
    authority: repo.stargazers_count > 500 ? 1.9 : 1.2,
  }));
}

async function searchHackerNews(query: string): Promise<RawHit[]> {
  const endpoint = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
    query
  )}&tags=story&hitsPerPage=5`;
  const data = await fetchJson<{
    hits?: Array<{
      title?: string;
      url?: string;
      objectID: string;
      points?: number;
      num_comments?: number;
      created_at?: string;
    }>;
  }>(endpoint);

  return (data.hits ?? [])
    .filter((h) => h.title)
    .map((h, idx) => ({
      title: h.title!,
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      snippet: `Hacker News · ${h.points ?? 0} points · ${h.num_comments ?? 0} comments`,
      engine: 'hackernews',
      rank: idx + 1,
      published_at: h.created_at?.slice(0, 10),
      authority: (h.points ?? 0) > 100 ? 1.5 : 1.0,
    }));
}

export function getEnginesForProfile(profile: SearchProfile, lang: string): string[] {
  switch (profile) {
    case 'academic':
      return ['openalex', 'arxiv', `wikipedia_${lang === 'ar' ? 'ar' : 'en'}`];
    case 'code':
      return ['github', 'hackernews', 'wikipedia_en'];
    case 'clean':
      return [`wikipedia_${lang === 'ar' ? 'ar' : 'en'}`];
    case 'standard':
    default:
      return [
        `wikipedia_${lang === 'ar' ? 'ar' : 'en'}`,
        'openalex',
        'arxiv',
        'github',
        'hackernews',
      ];
  }
}

export async function runBuiltinMetasearch(params: {
  query: string;
  profile: SearchProfile;
  lang: string;
  selectedEngines?: string[];
  maxResults: number;
  explain: boolean;
}): Promise<{ results: SearchResult[]; engines_queried: string[] }> {
  const { query, profile, lang, selectedEngines, maxResults, explain } = params;
  const enginesToRun =
    selectedEngines && selectedEngines.length > 0
      ? selectedEngines
      : getEnginesForProfile(profile, lang);

  const tasks: Array<Promise<RawHit[]>> = enginesToRun.map((engine) => {
    if (engine === 'wikipedia_ar') return searchWikipedia(query, 'ar').catch(() => []);
    if (engine === 'wikipedia_en') return searchWikipedia(query, 'en').catch(() => []);
    if (engine === 'openalex') return searchOpenAlex(query).catch(() => []);
    if (engine === 'arxiv') return searchArxiv(query).catch(() => []);
    if (engine === 'github') return searchGitHub(query).catch(() => []);
    if (engine === 'hackernews') return searchHackerNews(query).catch(() => []);
    return Promise.resolve([]);
  });

  const batches = await Promise.all(tasks);
  const allHits = batches.flat();

  // Deduplicate by normalized URL and aggregate multi-engine scores
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1);

  const merged = new Map<
    string,
    {
      title: string;
      url: string;
      snippet: string;
      engines: Set<string>;
      bestRank: number;
      authority: number;
      published_at?: string;
    }
  >();

  for (const hit of allHits) {
    const normUrl = hit.url.replace(/\/$/, '').toLowerCase();
    const existing = merged.get(normUrl);
    if (!existing) {
      merged.set(normUrl, {
        title: hit.title,
        url: hit.url,
        snippet: hit.snippet,
        engines: new Set([hit.engine]),
        bestRank: hit.rank,
        authority: hit.authority ?? 1.0,
        published_at: hit.published_at,
      });
    } else {
      existing.engines.add(hit.engine);
      existing.bestRank = Math.min(existing.bestRank, hit.rank);
      existing.authority = Math.max(existing.authority, hit.authority ?? 1.0);
      if (hit.snippet.length > existing.snippet.length) {
        existing.snippet = hit.snippet;
      }
    }
  }

  const scored: SearchResult[] = [];
  for (const entry of merged.values()) {
    const base_rank = Number((10 / (entry.bestRank + 0.5)).toFixed(2));
    const haystack = `${entry.title} ${entry.snippet}`.toLowerCase();
    const matchedTerms = terms.filter((t) => haystack.includes(t)).length;
    const term_match = Number((terms.length > 0 ? (matchedTerms / terms.length) * 3.5 : 1.0).toFixed(2));
    const multi_engine_bonus = Number(((entry.engines.size - 1) * 2.5).toFixed(2));
    const authority_bonus = Number(entry.authority.toFixed(2));
    const total = Number((base_rank + term_match + multi_engine_bonus + authority_bonus).toFixed(2));

    scored.push({
      title: entry.title,
      url: entry.url,
      snippet: entry.snippet,
      engines: Array.from(entry.engines),
      score: total,
      published_at: entry.published_at,
      domain: extractDomain(entry.url),
      ...(explain
        ? {
            explain: {
              base_rank,
              term_match,
              multi_engine_bonus,
              authority_bonus,
              total,
            },
          }
        : {}),
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    results: scored.slice(0, maxResults),
    engines_queried: enginesToRun,
  };
}
