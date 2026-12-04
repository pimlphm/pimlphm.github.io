import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export async function fetchPublicRepos(request = fetch) {
  const repos = [];
  for (let page = 1; page <= 100; page++) {
    const response = await request(`https://api.github.com/users/pimlphm/repos?type=owner&sort=pushed&direction=desc&per_page=100&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'pimlphm-homepage' },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}`);
    const batch = await response.json();
    if (!Array.isArray(batch)) throw new Error('Invalid GitHub repository list');
    repos.push(...batch);
    if (batch.length < 100) return repos;
  }
  throw new Error('GitHub pagination did not finish');
}

export async function refreshProjects({ current, catalogue, fetchRepos = fetchPublicRepos, now = new Date() }) {
  try {
    const approved = new Set(catalogue.filter(p => p.access === 'public').map(p => p.repo.toLowerCase()));
    const remote = await fetchRepos();
    if (!Array.isArray(remote)) throw new Error('Invalid GitHub repository list');
    const unique = new Map();
    for (const repo of remote) {
      if (!repo || typeof repo.private !== 'boolean' || typeof repo.owner?.login !== 'string' || typeof repo.html_url !== 'string') throw new Error('Malformed GitHub repository metadata');
      if (repo.private !== false || repo.visibility !== 'public' || repo.owner.login.toLowerCase() !== 'pimlphm' || repo.fork) continue;
      if (!approved.has(repo.html_url?.toLowerCase())) continue;
      if (!/^pimlphm\/[A-Za-z0-9_.-]+$/i.test(repo.full_name) || repo.html_url !== `https://github.com/${repo.full_name}` ||
          !Number.isFinite(Date.parse(repo.pushed_at)) || !Number.isSafeInteger(repo.id)) throw new Error('Invalid reviewed repository metadata');
      unique.set(repo.id, {
        id: repo.id, fullName: repo.full_name, url: repo.html_url,
        pushedAt: repo.pushed_at, language: repo.language ?? null, archived: repo.archived === true,
      });
    }
    const repositories = [...unique.values()].sort((a, b) => b.pushedAt.localeCompare(a.pushedAt) || a.fullName.localeCompare(b.fullName));
    return { lastSuccessAt: now.toISOString(), refresh: { attemptedAt: now.toISOString(), outcome: 'success' }, repositories };
  } catch (error) {
    console.error(`GitHub project verification unavailable: ${error.message}`);
    return { ...current, refresh: { attemptedAt: now.toISOString(), outcome: 'unavailable' } };
  }
}

async function main() {
  const path = resolve(root, 'data/github-projects.json');
  let current = { lastSuccessAt: null, repositories: [] };
  try { current = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const catalogue = JSON.parse(await readFile(resolve(root, 'data/code-projects.json'), 'utf8'));
  const result = await refreshProjects({ current, catalogue });
  if (!result.lastSuccessAt) throw new Error('No verified GitHub snapshot is available');
  await writeFile(`${path}.tmp`, `${JSON.stringify(result, null, 2)}\n`);
  await rename(`${path}.tmp`, path);
  const summary = `### GitHub projects\n\nVerification: **${result.refresh.outcome}**. Last success: ${result.lastSuccessAt}. Reviewed public repositories: ${result.repositories.length}.\n`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  if (result.refresh.outcome !== 'success') process.exitCode = 1;
}
if (import.meta.url === (process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '')) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
