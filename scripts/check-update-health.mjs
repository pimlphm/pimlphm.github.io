import { readFile, appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { snapshotTime } from '../lib/scholar-snapshot.mjs';

export function updateHealth(scholar, github, now = new Date()) {
  const problems = [];
  const maxAge = 14 * 86400000;
  const scholarTime = snapshotTime(scholar?.profile?.synced);
  if (!Number.isFinite(scholarTime) || now.getTime() - scholarTime > maxAge) {
    problems.push('Scholar verification is over 14 days old. The site retains dated values; source access needs attention.');
  } else if (scholar?.refresh?.outcome === 'unavailable') {
    problems.push('The latest Scholar verification failed. Check the provider summary and SERPAPI_KEY Actions secret; the last verified data remains on the site.');
  }
  const githubTime = Date.parse(github?.lastSuccessAt);
  if (!Number.isFinite(githubTime) || now.getTime() - githubTime > maxAge || github?.refresh?.outcome !== 'success') {
    problems.push('GitHub repository verification is unavailable or stale.');
  }
  return problems;
}
async function main() {
  const read = async path => JSON.parse(await readFile(new URL(`../data/${path}.json`, import.meta.url), 'utf8'));
  const problems = updateHealth(await read('scholar'), await read('github-projects'));
  const summary = `### Update health\n\n${problems.length ? problems.join('\n\n') : 'Both data sources have recent verified snapshots.'}\n`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length) process.exitCode = 1;
}
if (import.meta.url === (process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '')) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
