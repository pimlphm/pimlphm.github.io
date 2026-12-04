# Weikun Deng — academic homepage

Personal academic homepage for Weikun Deng (邓炜坤), built as a responsive React site and deployed with GitHub Pages.

## Local development

```bash
npm install
npm run dev
```

The GitHub Pages artifact is produced with:

```bash
npm run build:github
```

## Language

The homepage is published in English at `/`. Run `npm run test:site` to validate the English entry, metadata, project archive and publication catalogue.

## Automatic data updates

### GitHub project updates

The same Pages workflow fetches the owner's **public** GitHub repository list on every push, weekly run and recovery run. It updates `data/github-projects.json`, orders the reviewed code catalogue by `pushed_at` (code activity, not stars or description edits), and shows up to three repositories pushed in the last 90 days. The last successful verification date is displayed independently from Scholar's date. Failed or malformed responses preserve the last good snapshot and record an unavailable check.

Project descriptions and publication/demo links remain reviewed content in `data/code-projects.json`. Add a new public repository there to include it on the next build; unknown or private repositories are not imported automatically. This protects the owner's excluded material and unpublished plans. No access tokens or private repository metadata are sent to the browser. The existing explicitly listed private project is not crawled.

After scheduled/manual deployments, `npm run check:updates` fails if either source's latest verification failed or its verified snapshot is older than 14 days. Deployment can succeed while this final health check is red; inspect the individual source summaries. Successful periodic metadata audit commits provide actual repository activity; no empty keep-alive commits or local scheduled tasks are used. GitHub's scheduler and upstream availability remain external dependencies.

```bash
npm run refresh:github
npm run test:github-sync
npm run check:updates
```

### Scholar source

The repository's GitHub Pages workflow is scheduled every Monday at 10:17 Asia/Shanghai time (GitHub may delay scheduled jobs). It attempts to refresh the approved Google Scholar snapshot, validates all metrics and known record IDs, records the result in `data/scholar.json`, then rebuilds and deploys the site. Recovery runs on Tuesday and Wednesday at 14:47 request Scholar when this week's verification is missing or the latest attempt failed, even if an earlier attempt succeeded that week. This mechanism runs on GitHub and does not depend on a local computer.

Scheduled and manual refreshes obtain Google Scholar data through [SerpApi's author API](https://serpapi.com/google-scholar-author-api), a third-party provider. The Google Scholar author ID and approved publication IDs remain unchanged. Add the key once as the repository Actions secret **`SERPAPI_KEY`** in [Settings → Secrets and variables → Actions](https://github.com/pimlphm/pimlphm.github.io/settings/secrets/actions). Never commit it to source, JSON, a browser environment variable or an issue. The workflow exposes the secret only to the Scholar refresh step.

Each verification requests uncached results, validates the author, source timestamp, metrics, complete pagination and approved records, and saves only normalized citation data. A normal refresh needs one API request for this profile. Network/server failures get at most one retry per page; authentication and quota errors stop immediately. At most five pages are requested. Check the account's current limits at [SerpApi pricing](https://serpapi.com/pricing); GitHub scheduling and provider availability are not guaranteed.

If the key is missing, the provider fails, or the record set/metrics are invalid, the workflow preserves the last verified snapshot and records the failed attempt. The page and Actions summary distinguish a failed verification from a successful deployment. The final health gate fails even when an older snapshot is still recent. After saving the secret, open [Deploy GitHub Pages](https://github.com/pimlphm/pimlphm.github.io/actions/workflows/pages.yml) and choose **Run workflow** to verify the full path immediately. A manual run always requests fresh data, even if this week already has a verified snapshot.

The build exports the verified snapshot to `/data/scholar.json`. The page requests this file without browser caching when it opens, becomes visible again, and every five minutes while visible. All impact counts share this data, so an open or cached page can receive the latest published snapshot. These requests read the site's data; Google Scholar itself is still checked weekly. Invalid, unrelated or older responses do not replace the displayed snapshot.

With `SERPAPI_KEY` securely set in a local environment, run the same refresh and regression checks:

```bash
npm run refresh:scholar
npm run test:scholar-sync
```

The allowlist is intentional: citation counts and links update automatically, while a new Scholar record appears only after its uploaded `publication.json` explicitly supplies the matching `scholarId`. Duplicate and non-final records remain excluded.

The legacy `sync:scholar:local` / `check:scholar` commands still support manual HTML verification, but the automated workflow no longer depends on direct requests from shared GitHub runner addresses. No account credentials or API keys are included in the published site.

## Upload a published article

Create a folder under `content/publications/` from the included English template, then add the published PDF and an optional article figure. Pushing that folder to `main` activates the repository workflow, validates rights, metadata and DOI/title/file duplicates, then adds a valid record automatically to the publication list and year-grouped project archive before GitHub Pages redeploys.

Run the same validation locally:

```bash
npm run content:check
```

A bare PDF is intentionally not published automatically because it cannot reliably establish publication status, sharing rights or the canonical record. See `content/publications/README.md` for the upload format.

## PYRENEES laboratory

The English homepage includes the owner-supplied PYRENEES development plan: **Prognostics and cYber-physical Resilience Engineering Nexus for Equipment and System Safety**. Research directions, proposed equipment, the 30 m² area allocation, facilities, sensing and milestones are described as planned facilities, not confirmed installations. The laboratory is linked from the main navigation and profile area at `/#pyrenees`.

## Content provenance

The source-code section at `/#code` is maintained in `data/code-projects.json`.
Each entry records its research area, repository access, implementation status,
and optional paper or interactive-demo link. Public research repositories are
grouped by agriculture and resilience, maintenance and diagnostics,
physics-informed models, and knowledge and teaching. The Guangdong agricultural
resilience entry describes an uncalibrated scenario demonstration and links to
its private repository; this homepage does not publish its source or datasets.

Publication metadata links to publisher or repository records. Full-text links are limited to open or author-shared copies. Research figures are drawn from the author's published work.
