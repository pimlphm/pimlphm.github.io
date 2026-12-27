// API contract: https://serpapi.com/google-scholar-author-api
// Only this server-side workflow module receives the Actions secret.
import { setTimeout as delay } from 'node:timers/promises';
import { buildSnapshot } from './sync-scholar.mjs';

const PAGE_SIZE = 100;
const MAX_PAGES = 5;
const normalizeName = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('SerpApi returned an invalid citation metric.');
  return value;
}

function googleUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('SerpApi returned an invalid Scholar link.'); }
  if (url.origin !== 'https://scholar.google.com' || url.username || url.password) {
    throw new Error('SerpApi returned a link outside Google Scholar.');
  }
  return url;
}

function parseMetrics(table) {
  if (!Array.isArray(table)) throw new Error('SerpApi omitted the profile metrics.');
  const metric = key => {
    const rows = table.filter(row => row && Object.hasOwn(row, key));
    if (rows.length !== 1) throw new Error('SerpApi returned missing or duplicate profile metrics.');
    return count(rows[0][key]?.all);
  };
  return { citations: metric('citations'), hIndex: metric('h_index'), i10Index: metric('i10_index') };
}

export function parseSerpApiPage(data, profile, { now = new Date(), start = 0 } = {}) {
  // Do not forward provider error text, URLs or raw payloads into logs or JSON.
  if (data?.error || data?.search_metadata?.status !== 'Success') {
    throw new Error('SerpApi did not return a successful author result.');
  }
  const params = data.search_parameters;
  if (params?.engine !== 'google_scholar_author' || params.author_id !== profile.userId ||
      params.hl !== 'en' || Number(params.start ?? 0) !== start) {
    throw new Error('SerpApi returned a different author, language or result page.');
  }
  const source = googleUrl(data.search_metadata.google_scholar_author_url);
  if (source.pathname !== '/citations' || source.searchParams.get('user') !== profile.userId) {
    throw new Error('SerpApi returned a different Scholar profile URL.');
  }
  const observedAt = new Date(String(data.search_metadata.created_at ?? '').replace(' UTC', 'Z').replace(' ', 'T'));
  const age = now.getTime() - observedAt.getTime();
  if (!Number.isFinite(age) || age < -5 * 60_000 || age > 2 * 60 * 60_000) {
    throw new Error('SerpApi returned an undated or stale result.');
  }
  if ((start === 0 || data.author) && normalizeName(data.author?.name) !== normalizeName(profile.expectedName)) {
    throw new Error('SerpApi returned a different author name.');
  }
  if (!Array.isArray(data.articles) || data.articles.length > PAGE_SIZE || (start === 0 && !data.articles.length)) {
    throw new Error('SerpApi returned an invalid article list.');
  }
  if (data.articles.length < PAGE_SIZE && (data.serpapi_pagination?.next || data.pagination?.next)) {
    throw new Error('SerpApi returned incomplete article pagination.');
  }
  const metrics = start === 0 || data.cited_by?.table ? parseMetrics(data.cited_by?.table) : null;
  const records = data.articles.map(article => {
    const prefix = `${profile.userId}:`;
    if (typeof article?.citation_id !== 'string' || !article.citation_id.startsWith(prefix) ||
        !/^[\w-]+$/.test(article.citation_id.slice(prefix.length))) {
      throw new Error('SerpApi returned an invalid article identity.');
    }
    const recordUrl = googleUrl(article.link);
    if (recordUrl.pathname !== '/citations' || recordUrl.searchParams.get('user') !== profile.userId ||
        recordUrl.searchParams.get('citation_for_view') !== article.citation_id) {
      throw new Error('SerpApi returned a mismatched article link.');
    }
    if (!article.cited_by || !Object.hasOwn(article.cited_by, 'value')) {
      throw new Error('SerpApi omitted an article citation count.');
    }
    // Scholar's empty citation cell is represented as null by SerpApi.
    const citations = count(article.cited_by.value === null ? 0 : article.cited_by.value);
    const href = new URL('/citations', 'https://scholar.google.com');
    href.search = new URLSearchParams({ view_op: 'view_citation', hl: 'en', user: profile.userId, citation_for_view: article.citation_id }).toString();
    if (citations > 0) {
      const citedBy = googleUrl(article.cited_by.link);
      const cites = citedBy.searchParams.get('cites');
      if (citedBy.pathname !== '/scholar' || !/^\d+(,\d+)*$/.test(cites ?? '')) {
        throw new Error('SerpApi returned an invalid cited-by link.');
      }
      href.pathname = '/scholar';
      href.search = new URLSearchParams({ oi: 'bibs', hl: 'en', cites }).toString();
    }
    return { scholarId: article.citation_id.slice(prefix.length), citations, href: href.href };
  });
  return { metrics, records, observedAt };
}

async function requestPage(url, fetchImpl, wait) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
    } catch {
      if (attempt === 0) { await wait(2000); continue; }
      throw new Error('SerpApi connection failed or timed out.');
    }
    if (!response.ok) {
      if (response.status >= 500 && attempt === 0) { await wait(2000); continue; }
      if (response.status === 401 || response.status === 403) throw new Error('SerpApi authentication failed; check the SERPAPI_KEY Actions secret.');
      if (response.status === 429) throw new Error('SerpApi quota or rate limit reached; check the account dashboard.');
      throw new Error('SerpApi returned an unsuccessful HTTP response.');
    }
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('SerpApi returned a non-JSON response.');
    }
    try {
      const body = await response.text();
      if (body.length > 2_000_000) throw new Error();
      return JSON.parse(body);
    } catch { throw new Error('SerpApi returned invalid or oversized JSON.'); }
  }
}

export async function fetchSerpApiProfile(profile, { apiKey, fetchImpl = fetch, now = new Date(), wait = delay } = {}) {
  if (!apiKey?.trim()) throw new Error('SERPAPI_KEY is missing. Add it in this repository\'s Actions secrets.');
  const records = [];
  const seen = new Set();
  let metrics;
  let observedAt;
  for (let page = 0; page < MAX_PAGES; page++) {
    const start = page * PAGE_SIZE;
    // Never send the secret to a next-page URL supplied in a response.
    const url = new URL('https://serpapi.com/search.json');
    url.search = new URLSearchParams({
      engine: 'google_scholar_author', author_id: profile.userId, hl: 'en', sort: 'pubdate',
      num: String(PAGE_SIZE), start: String(start), no_cache: 'true', api_key: apiKey.trim(),
    }).toString();
    const parsed = parseSerpApiPage(await requestPage(url, fetchImpl, wait), profile, { now, start });
    if (page === 0) { metrics = parsed.metrics; observedAt = parsed.observedAt; }
    else if (parsed.metrics && JSON.stringify(parsed.metrics) !== JSON.stringify(metrics)) {
      throw new Error('Scholar metrics changed between pages; retry a complete snapshot.');
    }
    for (const record of parsed.records) {
      if (seen.has(record.scholarId)) throw new Error('SerpApi repeated an article identity across the result pages.');
      seen.add(record.scholarId);
      records.push(record);
    }
    if (parsed.records.length < PAGE_SIZE) {
      if (metrics.citations < Math.max(...records.map(record => record.citations)) ||
          metrics.hIndex > records.length || metrics.i10Index > records.length ||
          metrics.hIndex ** 2 > metrics.citations || metrics.i10Index * 10 > metrics.citations) {
        throw new Error('SerpApi returned inconsistent profile metrics.');
      }
      return { metrics, records, observedAt };
    }
  }
  throw new Error('SerpApi exceeded the bounded article-page limit; the snapshot is incomplete.');
}

export async function snapshotFromSerpApi(current, publicationCatalog, options = {}) {
  const parsed = await fetchSerpApiProfile(current.profile, options);
  const next = buildSnapshot(current, parsed, parsed.observedAt, publicationCatalog, { onUnreviewed: options.onUnreviewed });
  return { ...next, verification: { provider: 'serpapi', sourceUpdatedAt: parsed.observedAt.toISOString() } };
}
