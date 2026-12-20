import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Loader2,
  Moon,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from 'lucide-react';
import type {
  BackendMode,
  ResearchReport,
  ScrapeResponse,
  SearchProfile,
  SearchResponse,
} from '../server/types';
import { runBrowserMetasearch, runBrowserResearch } from './clientFallback';
import { copy, type Lang } from './i18n';

type ActiveTab = 'search' | 'research' | 'scrape';

interface StageState {
  plan: 'idle' | 'running' | 'completed';
  query: 'idle' | 'running' | 'completed';
  source: 'idle' | 'running' | 'completed';
  evidence: 'idle' | 'running' | 'completed';
  done: 'idle' | 'running' | 'completed';
}

interface StreamSource {
  url: string;
  title: string;
  engines?: string[];
  fetched?: boolean;
}

const EXAMPLE_QUERIES = [
  'tokio runtime rust',
  'BM25 ranking algorithm',
  'الذكاء الاصطناعي التوليدي',
  'retrieval augmented generation evaluation',
];

export default function App() {
  const [lang, setLang] = useState<Lang>('ar');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [activeTab, setActiveTab] = useState<ActiveTab>('search');

  // Dual-mode connection settings
  const [backendMode, setBackendMode] = useState<BackendMode>('auto');
  const [rustxngUrl, setRustxngUrl] = useState('http://127.0.0.1:29483');
  const [showConn, setShowConn] = useState(false);
  const [rustxngStatus, setRustxngStatus] = useState<{ ok: boolean; latency_ms?: number; error?: string }>({
    ok: false,
  });

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [profile, setProfile] = useState<SearchProfile>('standard');
  const [queryLang, setQueryLang] = useState<'ar' | 'en'>('en');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchData, setSearchData] = useState<SearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [expandedExplain, setExpandedExplain] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Research state
  const [researchQuery, setResearchQuery] = useState('');
  const [researchDepth, setResearchDepth] = useState<1 | 2 | 3>(2);
  const [researchLoading, setResearchLoading] = useState(false);
  const [stages, setStages] = useState<StageState>({
    plan: 'idle',
    query: 'idle',
    source: 'idle',
    evidence: 'idle',
    done: 'idle',
  });
  const [streamQueries, setStreamQueries] = useState<string[]>([]);
  const [streamSources, setStreamSources] = useState<StreamSource[]>([]);
  const [streamMetrics, setStreamMetrics] = useState<{
    sources: number;
    independent_sources: number;
    quotes: number;
    conflicts: number;
  } | null>(null);
  const [researchReport, setResearchReport] = useState<ResearchReport | null>(null);
  const [researchFallback, setResearchFallback] = useState(false);
  const [researchError, setResearchError] = useState<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  // Scrape state
  const [scrapeUrl, setScrapeUrl] = useState('');
  const [scrapeLoading, setScrapeLoading] = useState(false);
  const [scrapeData, setScrapeData] = useState<ScrapeResponse | null>(null);
  const [scrapeView, setScrapeView] = useState<'markdown' | 'links'>('markdown');

  const t = copy[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    checkHealth();
    return () => {
      eventSourceRef.current?.close();
    };
  }, []);

  async function checkHealth(overrideUrl?: string) {
    try {
      const urlToTest = overrideUrl ?? rustxngUrl;
      const res = await fetch(`/api/health?rustxngUrl=${encodeURIComponent(urlToTest)}`);
      const data = (await res.json()) as { rustxng?: { ok: boolean; latency_ms?: number; error?: string } };
      if (data.rustxng) setRustxngStatus(data.rustxng);
    } catch {
      setRustxngStatus({ ok: false, error: 'API offline' });
    }
  }

  function handleCopy(text: string, id: string) {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  }

  async function runSearch(e?: React.FormEvent, overrideQuery?: string) {
    e?.preventDefault();
    const q = (overrideQuery ?? searchQuery).trim();
    if (!q) return;
    if (overrideQuery) setSearchQuery(overrideQuery);

    setSearchLoading(true);
    setSearchError(null);
    try {
      const params = new URLSearchParams({
        q,
        mode: backendMode,
        profile,
        lang: queryLang,
        max_results: '12',
        explain: '1',
        rustxngUrl,
      });
      const res = await fetch(`/api/search?${params.toString()}`);
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        if (res.status === 404 || !contentType.includes('application/json')) {
          const browserData = await runBrowserMetasearch(q, profile, queryLang, 12);
          setSearchData(browserData);
          return;
        }
        const errData = await res.json().catch(() => ({}));
        throw new Error((errData as { error?: string }).error || 'Search failed');
      }
      const data = await res.json();
      setSearchData(data as SearchResponse);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Search error');
    } finally {
      setSearchLoading(false);
    }
  }

  function exportResults(format: 'json' | 'csv') {
    if (!searchData) return;
    const params = new URLSearchParams({
      q: searchData.query,
      mode: backendMode,
      profile,
      lang: queryLang,
      max_results: '12',
      format,
      rustxngUrl,
    });
    window.open(`/api/search?${params.toString()}`, '_blank');
  }

  async function runScrape(targetUrl?: string, switchTab = false) {
    const url = (targetUrl ?? scrapeUrl).trim();
    if (!url) return;
    if (targetUrl) setScrapeUrl(targetUrl);
    if (switchTab) setActiveTab('scrape');

    setScrapeLoading(true);
    try {
      const params = new URLSearchParams({
        url,
        mode: backendMode,
        include_fingerprint: '1',
        rustxngUrl,
      });
      const res = await fetch(`/api/scrape?${params.toString()}`);
      const data = (await res.json()) as ScrapeResponse;
      setScrapeData(data);
    } catch (err) {
      setScrapeData({
        url,
        status: 'error',
        provider_used: 'builtin',
        elapsed_ms: 0,
        title: url,
        error: err instanceof Error ? err.message : 'Scrape failed',
      });
    } finally {
      setScrapeLoading(false);
    }
  }

  function startResearch(e?: React.FormEvent) {
    e?.preventDefault();
    const q = researchQuery.trim();
    if (!q) return;

    eventSourceRef.current?.close();
    setResearchLoading(true);
    setResearchError(null);
    setResearchFallback(false);
    setResearchReport(null);
    setStreamQueries([]);
    setStreamSources([]);
    setStreamMetrics(null);
    setStages({
      plan: 'running',
      query: 'idle',
      source: 'idle',
      evidence: 'idle',
      done: 'idle',
    });

    const params = new URLSearchParams({
      q,
      depth: String(researchDepth),
      lang: queryLang,
      mode: backendMode,
      rustxngUrl,
    });
    const es = new EventSource(`/api/research?${params.toString()}`);
    eventSourceRef.current = es;

    es.addEventListener('notice', () => {
      setResearchFallback(true);
    });

    es.addEventListener('stage', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        name: keyof StageState;
        state: 'running' | 'completed';
      };
      setStages((prev) => ({ ...prev, [data.name]: data.state }));
    });

    es.addEventListener('query', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { query: string };
      setStreamQueries((prev) => [...prev, data.query]);
    });

    es.addEventListener('source', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as StreamSource;
      setStreamSources((prev) => [...prev, data]);
    });

    es.addEventListener('evidence', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        sources: number;
        independent_sources: number;
        quotes: number;
        conflicts: number;
      };
      setStreamMetrics(data);
    });

    es.addEventListener('done', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { report: ResearchReport };
      setResearchReport(data.report);
      setResearchLoading(false);
      es.close();
    });

    es.addEventListener('error', async (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { error?: string };
        if (data?.error) setResearchError(data.error);
        setResearchLoading(false);
        es.close();
      } catch {
        es.close();
        try {
          setStages({
            plan: 'completed',
            query: 'completed',
            source: 'completed',
            evidence: 'completed',
            done: 'completed',
          });
          const report = await runBrowserResearch(q, researchDepth, queryLang);
          setStreamMetrics({
            sources: report.sources.length,
            independent_sources: report.independent_domains,
            quotes: report.evidence.length,
            conflicts: 0,
          });
          setResearchReport(report);
        } catch {
          setResearchError('Research failed');
        } finally {
          setResearchLoading(false);
        }
      }
    });
  }

  function downloadMarkdownReport() {
    if (!researchReport) return;
    const blob = new Blob([researchReport.summary_markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `research-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">RX</div>
            <div>
              <div className="brand-title">RustXNG Studio</div>
              <div className="brand-sub">{t.brandSub}</div>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="Workspace modes">
            <button
              className={`nav-tab ${activeTab === 'search' ? 'active' : ''}`}
              onClick={() => setActiveTab('search')}
            >
              <Search size={15} />
              <span>{t.tabs.search}</span>
            </button>
            <button
              className={`nav-tab ${activeTab === 'research' ? 'active' : ''}`}
              onClick={() => setActiveTab('research')}
            >
              <Sparkles size={15} />
              <span>{t.tabs.research}</span>
            </button>
            <button
              className={`nav-tab ${activeTab === 'scrape' ? 'active' : ''}`}
              onClick={() => setActiveTab('scrape')}
            >
              <FileText size={15} />
              <span>{t.tabs.scrape}</span>
            </button>
          </nav>

          <div className="topbar-controls">
            <button
              className="btn btn-sm"
              onClick={() => setShowConn((v) => !v)}
              title={t.connection}
            >
              <span className={`status-dot ${rustxngStatus.ok ? 'ok' : 'off'}`} />
              <Server size={14} />
              <span>{t.connection}</span>
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setLang((l) => (l === 'ar' ? 'en' : 'ar'))}
            >
              <Globe size={14} />
              <span className="mono">{lang === 'ar' ? 'EN' : 'AR'}</span>
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
              aria-label="Toggle theme"
            >
              {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
            </button>
          </div>
        </div>

        {showConn && (
          <div className="connection-drawer">
            <div className="connection-inner">
              <div className="field-group">
                <label className="field-label">{t.connection}</label>
                <select
                  className="select"
                  value={backendMode}
                  onChange={(e) => setBackendMode(e.target.value as BackendMode)}
                >
                  <option value="auto">{t.modes.auto}</option>
                  <option value="builtin">{t.modes.builtin}</option>
                  <option value="rustxng">{t.modes.rustxng}</option>
                </select>
              </div>

              <div className="field-group" style={{ flex: 1, minWidth: 220 }}>
                <label className="field-label">{t.rustxngUrlLabel}</label>
                <input
                  className="input mono"
                  value={rustxngUrl}
                  onChange={(e) => setRustxngUrl(e.target.value)}
                  placeholder="http://127.0.0.1:29483"
                />
              </div>

              <button className="btn" onClick={() => checkHealth()}>
                {t.testConnection}
              </button>

              <span className="badge">
                <span className={`status-dot ${rustxngStatus.ok ? 'ok' : 'off'}`} />
                {rustxngStatus.ok
                  ? `${t.connected} (${rustxngStatus.latency_ms}ms)`
                  : t.disconnected}
              </span>
            </div>
          </div>
        )}
      </header>

      <main className="main-container">
        {activeTab === 'search' && (
          <section>
            <form className="search-box" onSubmit={(e) => runSearch(e)}>
              <div className="search-row">
                <div className="search-input-wrap">
                  <input
                    className="input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t.searchPlaceholder}
                  />
                </div>
                <button className="btn btn-primary" type="submit" disabled={searchLoading}>
                  {searchLoading ? <Loader2 size={16} className="spin" /> : <Search size={16} />}
                  <span>{searchLoading ? t.searching : t.searchBtn}</span>
                </button>
              </div>

              <div className="toolbar-row">
                <div className="chip-group">
                  {(['standard', 'academic', 'code', 'clean'] as SearchProfile[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      className={`chip ${profile === p ? 'active' : ''}`}
                      onClick={() => setProfile(p)}
                    >
                      {t.profiles[p]}
                    </button>
                  ))}
                </div>

                <div className="chip-group">
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    {t.resultLang}
                  </span>
                  <select
                    className="select"
                    style={{ padding: '0.25rem 0.5rem', fontSize: '0.8rem' }}
                    value={queryLang}
                    onChange={(e) => setQueryLang(e.target.value as 'ar' | 'en')}
                  >
                    <option value="en">English</option>
                    <option value="ar">العربية</option>
                  </select>
                </div>
              </div>
            </form>

            {searchData?.fallback_reason && (
              <div className="notice-banner">
                <AlertTriangle size={16} />
                <span>{t.fallbackNotice}</span>
              </div>
            )}

            {searchError && (
              <div className="notice-banner">
                <AlertTriangle size={16} />
                <span>{searchError}</span>
              </div>
            )}

            {searchData ? (
              <>
                <div className="meta-bar">
                  <div>
                    <strong className="mono">{searchData.total_results}</strong> results ·{' '}
                    <span className="mono">{searchData.elapsed_ms}ms</span> ·{' '}
                    <span className="badge mono">{searchData.provider_used}</span>
                  </div>
                  <div className="chip-group">
                    <button className="btn btn-sm" onClick={() => exportResults('json')}>
                      <Download size={13} /> {t.exportJson}
                    </button>
                    <button className="btn btn-sm" onClick={() => exportResults('csv')}>
                      <Download size={13} /> {t.exportCsv}
                    </button>
                  </div>
                </div>

                {searchData.results.length === 0 ? (
                  <div className="empty-state">
                    <p>{t.noResults}</p>
                  </div>
                ) : (
                  <div className="results-list">
                    {searchData.results.map((r) => {
                      const isExpanded = !!expandedExplain[r.url];
                      return (
                        <article key={r.url} className="result-card">
                          <div className="result-header">
                            <div>
                              <a
                                className="result-title"
                                href={r.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {r.title}
                              </a>
                              <div className="result-url mono">{r.url}</div>
                            </div>
                            <span className="badge badge-score mono">
                              {r.score.toFixed(2)}
                            </span>
                          </div>

                          <p className="result-snippet">{r.snippet}</p>

                          <div className="result-footer">
                            <div className="chip-group">
                              {r.engines.map((eng) => (
                                <span key={eng} className="badge mono">
                                  {eng}
                                </span>
                              ))}
                              {r.published_at && (
                                <span className="badge mono">{r.published_at}</span>
                              )}
                            </div>

                            <div className="chip-group">
                              {r.explain && (
                                <button
                                  className="btn btn-sm"
                                  onClick={() =>
                                    setExpandedExplain((prev) => ({
                                      ...prev,
                                      [r.url]: !prev[r.url],
                                    }))
                                  }
                                >
                                  <SlidersHorizontal size={12} /> {t.explainScore}
                                </button>
                              )}
                              <button
                                className="btn btn-sm"
                                onClick={() => runScrape(r.url, true)}
                              >
                                <FileText size={12} /> {t.scrapeAction}
                              </button>
                              <button
                                className="btn btn-sm"
                                onClick={() => handleCopy(`[${r.title}](${r.url})`, r.url)}
                              >
                                <Copy size={12} />{' '}
                                {copiedId === r.url ? t.copied : t.copyCite}
                              </button>
                              <a
                                className="btn btn-sm"
                                href={r.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <ExternalLink size={12} />
                              </a>
                            </div>
                          </div>

                          {isExpanded && r.explain && (
                            <div className="explain-box mono">
                              <span>base_rank: {r.explain.base_rank}</span>
                              <span>term_match: {r.explain.term_match}</span>
                              <span>multi_engine: +{r.explain.multi_engine_bonus}</span>
                              <span>authority: +{r.explain.authority_bonus}</span>
                              <strong>total: {r.explain.total}</strong>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div className="empty-state">
                <h2>{t.emptySearchTitle}</h2>
                <p>{t.emptySearchDesc}</p>
                <div className="chip-group" style={{ justifyContent: 'center' }}>
                  <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    {t.examplesLabel}
                  </span>
                  {EXAMPLE_QUERIES.map((q) => (
                    <button key={q} className="chip" onClick={() => runSearch(undefined, q)}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {activeTab === 'research' && (
          <section>
            <form className="search-box" onSubmit={startResearch}>
              <div className="search-row">
                <div className="search-input-wrap">
                  <input
                    className="input"
                    value={researchQuery}
                    onChange={(e) => setResearchQuery(e.target.value)}
                    placeholder={t.researchPlaceholder}
                  />
                </div>
                <button className="btn btn-primary" type="submit" disabled={researchLoading}>
                  {researchLoading ? <Loader2 size={16} /> : <Sparkles size={16} />}
                  <span>{researchLoading ? t.researching : t.researchBtn}</span>
                </button>
              </div>

              <div className="toolbar-row">
                <div className="chip-group">
                  <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    {t.depthLabel}
                  </span>
                  {([1, 2, 3] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      className={`chip ${researchDepth === d ? 'active' : ''}`}
                      onClick={() => setResearchDepth(d)}
                    >
                      {t.depths[d]}
                    </button>
                  ))}
                </div>
              </div>
            </form>

            {researchFallback && (
              <div className="notice-banner">
                <AlertTriangle size={16} />
                <span>{t.fallbackNotice}</span>
              </div>
            )}

            {researchError && (
              <div className="notice-banner">
                <AlertTriangle size={16} />
                <span>{researchError}</span>
              </div>
            )}

            <div className="pipeline-steps">
              {(['plan', 'query', 'source', 'evidence', 'done'] as const).map((st, idx) => (
                <div key={st} className={`stage-card ${stages[st]}`}>
                  {stages[st] === 'completed' ? (
                    <CheckCircle2 size={16} color="var(--green)" />
                  ) : stages[st] === 'running' ? (
                    <Loader2 size={16} color="var(--accent)" />
                  ) : (
                    <Layers size={16} color="var(--text-muted)" />
                  )}
                  <span>
                    {idx + 1}. {t.stages[st]}
                  </span>
                </div>
              ))}
            </div>

            {streamMetrics && (
              <div className="metrics-grid">
                <div className="metric-card">
                  <div className="metric-value">{streamMetrics.sources}</div>
                  <div className="metric-label">{t.metrics.sources}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-value">{streamMetrics.independent_sources}</div>
                  <div className="metric-label">{t.metrics.domains}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-value">{streamMetrics.quotes}</div>
                  <div className="metric-label">{t.metrics.quotes}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-value">{streamMetrics.conflicts}</div>
                  <div className="metric-label">{t.metrics.conflicts}</div>
                </div>
              </div>
            )}

            {streamQueries.length > 0 && !researchReport && (
              <div className="report-panel" style={{ marginBottom: '1rem' }}>
                <div className="chip-group" style={{ marginBottom: '0.75rem' }}>
                  {streamQueries.map((sq, i) => (
                    <span key={i} className="badge mono">
                      {sq}
                    </span>
                  ))}
                </div>
                <div className="results-list">
                  {streamSources.map((s, i) => (
                    <div key={i} style={{ fontSize: '0.84rem' }}>
                      <span className="badge mono">{s.fetched ? 'fetched' : 'snippet'}</span>{' '}
                      <a href={s.url} target="_blank" rel="noreferrer" className="result-title">
                        {s.title}
                      </a>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {researchReport && (
              <div className="report-panel">
                <div className="meta-bar">
                  <span className="mono">
                    {researchReport.elapsed_ms}ms · {researchReport.provider_used}
                  </span>
                  <div className="chip-group">
                    <button
                      className="btn btn-sm"
                      onClick={() =>
                        handleCopy(researchReport.summary_markdown, 'research-md')
                      }
                    >
                      <Copy size={13} />{' '}
                      {copiedId === 'research-md' ? t.copied : t.copyCite}
                    </button>
                    <button className="btn btn-sm" onClick={downloadMarkdownReport}>
                      <Download size={13} /> {t.downloadMd}
                    </button>
                  </div>
                </div>
                <div className="markdown-view">{researchReport.summary_markdown}</div>
              </div>
            )}
          </section>
        )}

        {activeTab === 'scrape' && (
          <section>
            <form
              className="search-box"
              onSubmit={(e) => {
                e.preventDefault();
                runScrape();
              }}
            >
              <div className="search-row">
                <div className="search-input-wrap">
                  <input
                    className="input mono"
                    value={scrapeUrl}
                    onChange={(e) => setScrapeUrl(e.target.value)}
                    placeholder={t.scrapePlaceholder}
                  />
                </div>
                <button className="btn btn-primary" type="submit" disabled={scrapeLoading}>
                  {scrapeLoading ? <Loader2 size={16} /> : <FileText size={16} />}
                  <span>{scrapeLoading ? t.scraping : t.scrapeBtn}</span>
                </button>
              </div>
            </form>

            {scrapeData && scrapeData.status === 'error' && (
              <div className="notice-banner">
                <AlertTriangle size={16} />
                <span>{scrapeData.error}</span>
              </div>
            )}

            {scrapeData && scrapeData.status === 'ok' && (
              <div className="report-panel">
                <div className="meta-bar">
                  <div>
                    <strong>{scrapeData.title}</strong>
                    <div className="chip-group" style={{ marginTop: '0.35rem' }}>
                      <span className="badge mono">{scrapeData.elapsed_ms}ms</span>
                      <span className="badge mono">
                        {scrapeData.word_count ?? 0} {t.words}
                      </span>
                      {scrapeData.fingerprint && (
                        <span className="badge mono">
                          {t.fingerprint}: {scrapeData.fingerprint}
                        </span>
                      )}
                      <span className="badge mono">{scrapeData.provider_used}</span>
                    </div>
                  </div>
                  <div className="chip-group">
                    <button
                      className={`chip ${scrapeView === 'markdown' ? 'active' : ''}`}
                      onClick={() => setScrapeView('markdown')}
                    >
                      {t.markdownTab}
                    </button>
                    <button
                      className={`chip ${scrapeView === 'links' ? 'active' : ''}`}
                      onClick={() => setScrapeView('links')}
                    >
                      {t.linksTab} ({scrapeData.links?.length ?? 0})
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => handleCopy(scrapeData.markdown ?? '', 'scrape-md')}
                    >
                      <Copy size={13} />{' '}
                      {copiedId === 'scrape-md' ? t.copied : t.copyCite}
                    </button>
                  </div>
                </div>

                {scrapeView === 'markdown' ? (
                  <div className="markdown-view">{scrapeData.markdown}</div>
                ) : (
                  <ul style={{ paddingInlineStart: '1.2rem', margin: 0 }}>
                    {(scrapeData.links ?? []).map((link) => (
                      <li key={link} style={{ marginBottom: '0.35rem' }}>
                        <a href={link} target="_blank" rel="noreferrer" className="result-url mono">
                          {link}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
