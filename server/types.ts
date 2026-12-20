export type BackendMode = 'auto' | 'builtin' | 'rustxng';
export type SearchProfile = 'standard' | 'academic' | 'code' | 'clean';

export interface ScoreBreakdown {
  base_rank: number;
  term_match: number;
  multi_engine_bonus: number;
  authority_bonus: number;
  total: number;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  engines: string[];
  score: number;
  published_at?: string;
  domain: string;
  explain?: ScoreBreakdown;
}

export interface SearchResponse {
  query: string;
  profile: SearchProfile;
  provider_used: 'builtin' | 'rustxng';
  fallback_reason?: string;
  elapsed_ms: number;
  total_results: number;
  engines_queried: string[];
  results: SearchResult[];
}

export interface ScrapeResponse {
  url: string;
  status: 'ok' | 'error';
  provider_used: 'builtin' | 'rustxng';
  elapsed_ms: number;
  title: string;
  description?: string;
  markdown?: string;
  links?: string[];
  word_count?: number;
  fingerprint?: string;
  error?: string;
}

export interface EvidenceQuote {
  source_index: number;
  source_title: string;
  source_url: string;
  domain: string;
  quote: string;
}

export interface ResearchReport {
  query: string;
  depth: number;
  elapsed_ms: number;
  provider_used: 'builtin' | 'rustxng';
  sub_queries: string[];
  sources: SearchResult[];
  independent_domains: number;
  evidence: EvidenceQuote[];
  conflicts: string[];
  summary_markdown: string;
}
