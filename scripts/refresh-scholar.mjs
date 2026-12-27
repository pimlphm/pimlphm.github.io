import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canUseScholarSnapshot, weeklyRefreshDue } from '../lib/scholar-snapshot.mjs';
import { snapshotFromSerpApi } from './scholar-serpapi.mjs';
import { buildSnapshot, parseScholarProfile } from './sync-scholar.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dataPath = resolve(root, 'data/scholar.json');

function readPublicProfile() {
  const env = { ...process.env };
  delete env.SERPAPI_KEY;
  const result = spawnSync(process.platform === 'win32' ? 'powershell' : 'pwsh', [
    '-NoProfile', '-NonInteractive', '-File', 'scripts/sync-scholar-local.ps1', '-ProfileOnly',
  ], { cwd: root, env, encoding: 'utf8', timeout: 45_000, maxBuffer: 3_000_000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error('The public Scholar profile could not be retrieved.');
  return result.stdout;
}

export async function verifyScholar(current, publications, {
  apiKey, requestApi = snapshotFromSerpApi, readProfile = readPublicProfile, now = new Date(),
  onUnreviewed = count => console.log(`::warning::${count} unreviewed Scholar records omitted from the publication list. Check the profile for new papers or duplicate versions.`),
} = {}) {
  if (apiKey?.trim()) {
    try {
      return await requestApi(current, publications, { apiKey, now, onUnreviewed });
    } catch {
      console.log('::warning::SerpApi could not verify the author. Checking the public profile once.');
    }
  }
  const parsed = parseScholarProfile(await readProfile(), current.profile);
  const next = buildSnapshot(current, parsed, now, publications, { onUnreviewed });
  return { ...next, verification: { provider: 'google-scholar', observedAt: now.toISOString() } };
}

export async function refreshScholar({ current, scheduled, run, now = new Date() }) {
  if (scheduled && !weeklyRefreshDue(current, now)) return { snapshot: current, skipped: true, success: true };
  let snapshot = current;
  let success = false;
  try {
    const candidate = await run();
    if (!canUseScholarSnapshot(candidate, current)) throw new Error('Invalid or older Scholar data.');
    snapshot = candidate;
    success = true;
  }
  catch (error) { console.error(`Scholar verification unavailable: ${error.message}`); }
  return {
    snapshot: { ...snapshot, refresh: { attemptedAt: now.toISOString(), outcome: success ? 'success' : 'unavailable' } },
    skipped: false,
    success,
  };
}

async function report(snapshot) {
  const lines = [
    '### Google Scholar data',
    `Last verified: **${snapshot.profile.synced}** · **${snapshot.profile.citations} citations** · h-index ${snapshot.profile.hIndex} · i10-index ${snapshot.profile.i10Index}.`,
    snapshot.refresh?.outcome === 'unavailable'
      ? 'The latest verification attempt failed. The last verified snapshot is retained. A successful Pages deployment does not mean Scholar data was refreshed.'
      : `Verified using ${snapshot.verification?.provider === 'serpapi' ? 'SerpApi' : 'the public Google Scholar profile'}.`,
  ];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n\n')}\n`);
}

async function main() {
  const current = JSON.parse(await readFile(dataPath, 'utf8'));
  if (process.argv.includes('--report')) return report(current);
  const result = await refreshScholar({
    current,
    scheduled: process.env.GITHUB_EVENT_NAME === 'schedule',
    run: async () => {
      const publications = JSON.parse(await readFile(resolve(root, 'data/publications.generated.json'), 'utf8'));
      return verifyScholar(current, publications, { apiKey: process.env.SERPAPI_KEY });
    },
  });
  if (result.skipped) {
    console.log('This week already has a verified snapshot; no recovery request is needed.');
    return;
  }
  const temporaryPath = `${dataPath}.refresh.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(result.snapshot, null, 2)}\n`);
  await rename(temporaryPath, dataPath);
  if (!result.success) {
    console.log('::warning::Scholar verification failed. The previous metrics and verification date are unchanged. Check source availability and the optional SERPAPI_KEY.');
    process.exitCode = 1;
  } else {
    console.log(`Verified ${result.snapshot.profile.distinctOutputs} outputs and ${result.snapshot.profile.citations} citations via ${result.snapshot.verification.provider}.`);
  }
}

if (import.meta.url === (process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '')) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
