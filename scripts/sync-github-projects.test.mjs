import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { refreshProjects, fetchPublicRepos } from './sync-github-projects.mjs';
import { updateHealth } from './check-update-health.mjs';

const catalogue = [
  { repo: 'https://github.com/pimlphm/one', access: 'public' },
  { repo: 'https://github.com/pimlphm/two', access: 'public' },
  { repo: 'https://github.com/pimlphm/private', access: 'private' },
];
const repo = (name, extra = {}) => ({
  id: name === 'one' ? 1 : 2, full_name: `pimlphm/${name}`, name,
  owner: { login: 'pimlphm' }, private: false, visibility: 'public',
  html_url: `https://github.com/pimlphm/${name}`, fork: false, archived: false,
  pushed_at: '2026-12-01T00:00:00Z', language: 'Python', stargazers_count: 0, ...extra,
});
const now = new Date('2026-12-04T00:00:00Z');
test('public reviewed repos only, deduplicated and sorted by actual push time', async () => {
  const result = await refreshProjects({ current: {}, catalogue, now, fetchRepos: async () => [
    repo('one'), repo('one'), repo('two', { pushed_at: '2026-12-03T00:00:00Z' }),
    repo('private', { private: true }), repo('unreviewed'), repo('foreign', { owner: { login: 'someone' } }),
  ] });
  assert.deepEqual(result.repositories.map(r => r.fullName), ['pimlphm/two', 'pimlphm/one']);
  assert.equal(result.lastSuccessAt, now.toISOString());
  assert.equal(result.refresh.outcome, 'success');
});
test('a successful inventory removes a now-private or missing repository', async () => {
  const result = await refreshProjects({ current: { repositories: [{ fullName: 'pimlphm/one' }] }, catalogue, now, fetchRepos: async () => [] });
  assert.deepEqual(result.repositories, []);
});
test('API errors or malformed responses retain last good data and verification date', async () => {
  const current = { lastSuccessAt: '2026-12-01T00:00:00Z', repositories: [{ fullName: 'pimlphm/one' }] };
  for (const fetchRepos of [async () => { throw Error('HTTP 403'); }, async () => [repo('one', { pushed_at: 'bad' })]]) {
    const result = await refreshProjects({ current, catalogue, now, fetchRepos });
    assert.equal(result.lastSuccessAt, current.lastSuccessAt);
    assert.deepEqual(result.repositories, current.repositories);
    assert.equal(result.refresh.outcome, 'unavailable');
  }
});
test('pagination fetches all public pages and rejects API failures', async () => {
  const calls = [];
  const repos = await fetchPublicRepos(async url => {
    calls.push(url);
    return { ok: true, json: async () => calls.length === 1 ? Array.from({ length: 100 }, () => repo('one')) : [repo('two')] };
  });
  assert.equal(repos.length, 101);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /page=2/);
  await assert.rejects(fetchPublicRepos(async () => ({ ok: false, status: 429 })), /429/);
});
test('a deployed site with stale Scholar data does not pass the update health gate', () => {
  const github = { lastSuccessAt: now.toISOString(), refresh: { outcome: 'success' } };
  assert.match(updateHealth({ profile: { synced: '3 Nov 2026' } }, github, now).join(' '), /Scholar/);
  assert.deepEqual(updateHealth({ profile: { synced: '1 Dec 2026' } }, github, now), []);
  assert.match(updateHealth({ profile: { synced: '1 Dec 2026' } }, { ...github, refresh: { outcome: 'unavailable' } }, now).join(' '), /GitHub/);
});

test('the Pages workflow refreshes, persists and checks both sources after deploying', async () => {
  const workflow = await readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');
  assert.match(workflow, /Refresh reviewed public GitHub projects[\s\S]*run: npm run refresh:github/);
  assert.match(workflow, /git add data\/scholar.json data\/github-projects.json/);
  assert.ok(workflow.indexOf('Flag unavailable or stale data') > workflow.indexOf('name: Deploy'));
  assert.match(workflow, /run: npm run check:updates/);
});
