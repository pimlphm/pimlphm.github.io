import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fetchSerpApiProfile, parseSerpApiPage, snapshotFromSerpApi } from './scholar-serpapi.mjs';
import { refreshScholar } from './refresh-scholar.mjs';
import { updateHealth } from './check-update-health.mjs';

const current = JSON.parse(await readFile(new URL('../data/scholar.json', import.meta.url), 'utf8'));
// Keep test dates/counts independent of the live snapshot refreshed before CI tests.
current.profile = { ...current.profile, synced: '3 Nov 2026', citations: 12, hIndex: 1, i10Index: 1 };
Object.values(current.works).forEach((work, index) => { work.citations = index === 0 ? 12 : 0; });
const profile = current.profile;
const now = new Date('2026-12-04T04:00:00Z');
const apiKey = 'fixture-secret-never-published';
const options = { apiKey, now, wait: async () => {} };
function article(id, citations = 0) {
  return {
    citation_id: `${profile.userId}:${id}`,
    link: `https://scholar.google.com/citations?user=${profile.userId}&citation_for_view=${profile.userId}:${id}`,
    cited_by: { value: citations || null, link: citations ? 'https://scholar.google.com/scholar?cites=123' : null },
  };
}
function responseData(start = 0, articles) {
  return {
    search_metadata: { status: 'Success', created_at: '2026-12-04 03:59:00 UTC', google_scholar_author_url: profile.href },
    search_parameters: { engine: 'google_scholar_author', author_id: profile.userId, hl: 'en', start },
    author: { name: 'Weikun Deng' },
    cited_by: { table: [{ citations: { all: 500 } }, { h_index: { all: 9 } }, { i10_index: { all: 9 } }] },
    articles: articles ?? [
      ...Object.values(current.works).map(work => article(work.scholarId, work.citations)),
      ...current.ignoredScholarIds.map(id => article(id)),
    ],
  };
}
const response = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const from = data => ({ ...options, fetchImpl: async () => response(data) });

test('an API snapshot updates verified metrics and approved citations without publishing excluded records or provider payloads', async () => {
  const data = responseData();
  data.private_debug = apiKey;
  data.articles[0].link += `&api_key=${apiKey}`;
  data.articles[0].cited_by.link += `&api_key=${apiKey}`;
  const next = await snapshotFromSerpApi(current, [], from(data));
  assert.equal(next.profile.citations, 500);
  assert.equal(next.profile.synced, '4 Dec 2026');
  assert.equal(next.profile.distinctOutputs, Object.keys(current.works).length);
  assert.deepEqual(Object.keys(next.works), Object.keys(current.works));
  assert.equal(next.verification.provider, 'serpapi');
  assert.equal(next.verification.sourceUpdatedAt, '2026-12-04T03:59:00.000Z');
  assert.doesNotMatch(JSON.stringify(next), /fixture-secret|private_debug|api_key/);
  assert.notEqual(current.profile.synced, next.profile.synced);
});

test('explicit zero and null citation cells work; omitted or malformed counts do not become zero', () => {
  for (const value of [0, null]) {
    const data = responseData();
    data.articles[0].cited_by.value = value;
    assert.equal(parseSerpApiPage(data, profile, { now }).records[0].citations, 0);
  }
  for (const value of [undefined, -1, '2', 1.2, Number.MAX_SAFE_INTEGER + 1]) {
    const data = responseData();
    data.articles[0].cited_by.value = value;
    assert.throws(() => parseSerpApiPage(data, profile, { now }), /metric/);
  }
  const data = responseData();
  delete data.articles[0].cited_by;
  assert.throws(() => parseSerpApiPage(data, profile, { now }), /omitted/);
});

test('wrong authors, unrelated links, stale results and incomplete responses fail closed', () => {
  const edits = [
    data => { data.search_parameters.author_id = 'wrong'; },
    data => { data.author.name = 'Different person'; },
    data => { data.search_parameters.hl = 'fr'; },
    data => { data.search_parameters.start = 100; },
    data => { data.search_metadata.google_scholar_author_url = 'https://example.com/'; },
    data => { data.search_metadata.created_at = '2026-11-04 03:59:00 UTC'; },
    data => { data.search_metadata.created_at = '2026-12-05 03:59:00 UTC'; },
    data => { delete data.search_metadata.created_at; },
    data => { data.search_metadata.status = 'Processing'; },
    data => { data.articles[0].citation_id = 'wrong:alpha'; },
    data => { data.articles[0].link = data.articles[1].link; },
    data => { data.articles[0].cited_by.link = 'https://example.com/?cites=123'; },
    data => { data.cited_by.table.pop(); },
    data => { data.cited_by.table.push(data.cited_by.table[0]); },
    data => { data.cited_by.table[0].citations.all = -1; },
    data => { data.serpapi_pagination = { next: 'https://example.com/' }; },
    data => { delete data.articles; },
  ];
  for (const edit of edits) {
    const data = responseData(); edit(data);
    assert.throws(() => parseSerpApiPage(data, profile, { now }));
  }
});

test('unknown, missing and repeated Scholar records cannot silently alter the publication catalogue', async () => {
  const extra = responseData(); extra.articles.push(article('new-record'));
  await assert.rejects(snapshotFromSerpApi(current, [], from(extra)), /Unreviewed/);
  const approved = await snapshotFromSerpApi(current, [{ id: 'uploaded-paper', scholarId: 'new-record' }], from(extra));
  assert.equal(approved.works['uploaded-paper'].citations, 0);
  const missing = responseData(); missing.articles.shift();
  await assert.rejects(snapshotFromSerpApi(current, [], from(missing)), /missing/);
  const repeated = responseData(); repeated.articles.push(repeated.articles[0]);
  await assert.rejects(snapshotFromSerpApi(current, [], from(repeated)), /repeated/);
});

test('pagination is bounded, uses only the fixed endpoint, and requests uncached results', async () => {
  const calls = [];
  const parsed = await fetchSerpApiProfile(profile, { ...options, fetchImpl: async (url, init) => {
    calls.push(url);
    assert.equal(url.origin, 'https://serpapi.com');
    assert.equal(url.searchParams.get('api_key'), apiKey);
    assert.equal(url.searchParams.get('no_cache'), 'true');
    assert.equal(url.searchParams.get('num'), '100');
    assert.equal(init.redirect, 'error');
    const start = Number(url.searchParams.get('start'));
    return response(responseData(start, Array.from({ length: start === 0 ? 100 : 1 }, (_, index) => article(`id-${start + index}`))));
  } });
  assert.equal(parsed.records.length, 101);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].searchParams.get('start'), '100');
  let count = 0;
  await assert.rejects(fetchSerpApiProfile(profile, { ...options, fetchImpl: async url => {
    count++;
    const start = Number(url.searchParams.get('start'));
    return response(responseData(start, Array.from({ length: 100 }, (_, index) => article(`id-${start + index}`))));
  } }), /page limit/);
  assert.equal(count, 5);
});

test('duplicate pages, inconsistent metrics and a failed final page never become a verified snapshot', async () => {
  for (const scenario of ['duplicate', 'metrics', 'failure']) {
    await assert.rejects(fetchSerpApiProfile(profile, { ...options, fetchImpl: async url => {
      const start = Number(url.searchParams.get('start'));
      if (start && scenario === 'failure') return new Response('', { status: 503 });
      const data = responseData(start, start ? [article(scenario === 'duplicate' ? 'id-0' : 'last')] : Array.from({ length: 100 }, (_, index) => article(`id-${index}`)));
      if (start && scenario === 'metrics') data.cited_by.table[0].citations.all++;
      return response(data);
    } }));
  }
  const data = responseData(); data.cited_by.table[0].citations.all = 1;
  await assert.rejects(fetchSerpApiProfile(profile, from(data)), /inconsistent/);
});

test('transient transport and server failures get one retry; authentication and quota failures stop immediately', async () => {
  for (const failure of ['network', 503, 401, 403, 429]) {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      if (calls > 1) return response(responseData());
      if (failure === 'network') throw new Error(`Request URL contained ${apiKey}`);
      return new Response('', { status: failure });
    };
    if (failure === 'network' || failure === 503) {
      await fetchSerpApiProfile(profile, { ...options, fetchImpl });
      assert.equal(calls, 2);
    } else {
      await assert.rejects(fetchSerpApiProfile(profile, { ...options, fetchImpl }));
      assert.equal(calls, 1);
    }
  }
});

test('missing credentials and provider errors preserve the last snapshot without exposing secrets', async () => {
  const original = structuredClone(current);
  let calls = 0;
  await assert.rejects(fetchSerpApiProfile(profile, { apiKey: '', fetchImpl: async () => { calls++; } }), /SERPAPI_KEY is missing/);
  assert.equal(calls, 0);
  for (const fetchImpl of [
    async () => { throw new Error(`Failed URL: ${apiKey}`); },
    async () => response({ error: `invalid key: ${apiKey}` }),
    async () => new Response(apiKey, { headers: { 'content-type': 'application/json' } }),
    async () => new Response(apiKey, { headers: { 'content-type': 'text/html' } }),
  ]) {
    await assert.rejects(fetchSerpApiProfile(profile, { ...options, fetchImpl }), error => {
      assert.ok(!error.stack.includes(apiKey)); return true;
    });
  }
  const result = await refreshScholar({ current, scheduled: false, now,
    run: () => snapshotFromSerpApi(current, [], { ...options, apiKey: '' }),
  });
  assert.equal(result.success, false);
  assert.deepEqual(result.snapshot.profile, original.profile);
  assert.deepEqual(result.snapshot.works, original.works);
  assert.deepEqual(current, original);
  assert.equal(result.snapshot.refresh.outcome, 'unavailable');
  const recentButFailed = { ...result.snapshot, profile: { ...result.snapshot.profile, synced: '4 Dec 2026' } };
  assert.match(updateHealth(recentButFailed, { lastSuccessAt: now.toISOString(), refresh: { outcome: 'success' } }, now).join(' '), /latest Scholar verification failed/);
});

test('only the Scholar refresh step receives the secret; the browser never imports the provider', async () => {
  const workflow = await readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');
  assert.match(workflow, /name: Refresh approved Google Scholar data[\s\S]*env:\s*\n\s*SERPAPI_KEY: \$\{\{ secrets.SERPAPI_KEY \}\}\s*\n\s*run: npm run refresh:scholar/);
  assert.equal((workflow.match(/secrets.SERPAPI_KEY/g) ?? []).length, 1);
  for (const path of ['app/home.tsx', 'app/use-scholar.ts', 'github/main.tsx']) {
    assert.doesNotMatch(await readFile(new URL(`../${path}`, import.meta.url), 'utf8'), /scholar-serpapi|SERPAPI_KEY/);
  }
});
