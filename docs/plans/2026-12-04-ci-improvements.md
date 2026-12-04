# CI improvements plan

## Global Constraints
- Node: `engines` stays `>=22.16`. Shell `node` is 18; use `npx -y node@22.16.0` / `npx -y node@24`, or `export PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH`.
- Node 23+ prints the spec reporter by default; add `--test-reporter=tap` to grep results.
- Runtime dependencies stay unchanged. New tools are devDependencies only.
- Stay on branch `ci-improvements`. Never push. Do not stage `.gitignore` hunks that were already uncommitted (the `context-snapshot.json` lines), `session-log.md` or `state.md`.
- Never read `.env`.
- Match existing code style and workflow style (comments short and plain).

## Review Focus
- The HTTP/1.0 truncated export must end in a reset on Node 22.16 and 24.
- Lint cleanup must not change behavior.
- The browser test must fail on a real front-end error and must not be flaky.

### Task 1: Fix the truncated HTTP/1.0 export on Node 22
- [x] done

`tests/server/views.test.js:121` ("an HTTP/1.0 export that fails part way ends in a reset, not a clean close") fails on Node 22.16 and 22.23.5 (`undefined == 'ECONNRESET'`) and passes on Node 24. Relevant code: the export handler in `src/server/server.js` (around lines 145-170).

- Find the root cause with evidence before changing code; state it in the report.
- Fix it in the server, not by weakening or skipping the test.
- Verify: full `node --test` passes on both 22.16.0 and 24.
- Commit.

### Task 2: Add Biome lint and a CI job
- [ ] done

- Add `@biomejs/biome` (exact version, devDependency), `biome.json`, and script `"lint": "biome lint"`.
- Lint only: formatter and assist off. Scope: `src`, `public`, `tests`, `scripts`.
- Turn off the style-preference rules `useNodejsImportProtocol` and `useTemplate`.
- The front end is classic scripts sharing globals (see `public/index.html`). Try `correctness/noUndeclaredVariables`; enable it if it is clean with a short declared-globals list, otherwise leave it off and say why in the report.
- Fix every remaining error and warning. Where a rule is wrong for this code, disable it in config (or with a scoped override/suppression) with a reason, rather than contorting code. List any finding that was a real bug.
- Infos may remain, but `npm run lint` must exit 0 and CI must fail on warnings (`--error-on-warnings`).
- Add a `lint` job to `.github/workflows/test.yml` (checkout@v7, setup-node@v6 with node 24 and npm cache, `npm ci`, `npm run lint`).
- Verify: `npm run lint` exits 0; full tests pass on 22.16.0 and 24.
- Commit.

### Task 3: Add a Playwright browser smoke test and a CI job
- [ ] done

- Add `@playwright/test` (exact version, devDependency), `playwright.config.js` (Chromium only), `e2e/smoke.spec.js`, script `"test:e2e": "playwright test"`. `node --test` must not pick up the e2e files.
- The config starts the app itself (`webServer`) with `DEMO=true`, on a non-default port, with a temporary `DATA_DIR`, and waits for it to answer. Read `src/server/config.js` and `src/demo/demo.js` first. It must not touch `./data` or need credentials or `.env`.
- The test opens every tab listed by the app's tab bar (including Info sub-tabs), waits for each to finish loading, and asserts each shows content. It fails on any console error, uncaught page error, or failed/4xx/5xx request. No screenshot comparisons.
- Prove it can fail: temporarily break a front-end script, see the test fail, restore. Report the output.
- Add an `e2e` job to `.github/workflows/test.yml` (Node 24, `npm ci`, `npx playwright install --with-deps chromium`, `npm run test:e2e`).
- Add `test-results/` and `playwright-report/` to `.gitignore` and `.dockerignore`; stage only your own `.gitignore` hunk.
- Update the README "CI and releases" and tests sections to mention lint, the browser test and the Node matrix.
- If Chromium cannot run on this machine (no sudo), run it in the `mcr.microsoft.com/playwright` Docker image of the same version, on a copy of the repo.
- Verify: browser test passes 3 times in a row; lint exits 0; full tests pass on 24; `docker build .` succeeds.
- Commit.
