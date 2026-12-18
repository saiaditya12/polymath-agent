# Polymath Agent

A standalone Windows PowerShell and Node.js tool for college-authorized, ungraded C practice on the VNRVJIET Polymath tenant. It uses a dedicated Chromium profile, Groq and a local C compiler. It runs independently of Codex and ChatGPT.

## Install

Install Node.js 24 or later, npm, Windows PowerShell and GCC on PATH. From the project directory run

```powershell
npm ci
npx playwright install chromium
gcc --version
```

## Configure a new installation

Skip setup if you already have a working local configuration. The setup script prompts privately for the key, updates the local plaintext file and asks you to type ENABLE before allowing Groq requests. Requests use your Groq quota.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
.\setup-groq.ps1
.\run-groq.ps1 -Action login -Account learner
```

Replace `learner` with a non-secret alias. Sign in manually and close the dedicated browser before opening an exercise. Use a separate alias for each account. Discovery binds the visible account identity to the alias.

```powershell
node src/cli.js discover --account learner --weeks 1-12 --difficulties easy,medium,hard
```

Inspect the discovered sets and platform terms. The next example authorizes only Week 1 Easy. Use it only if the college permits AI assistance, platform testing and submission for that ungraded set and you accept the terms. The command replaces the alias's local authorization file with the selected scope. For a narrower selection use [the example manifest](authorization.example.json) with exact discovered IDs and titles. The timed-session terms gate also requires `allowTerms` for approved terms.

```powershell
node src/cli.js authorize --account learner --weeks 1 --difficulties easy --confirm-ungraded-ai-permitted --allow-platform-run --allow-submit --allow-finalize --accept-terms
```

## Run and monitor

```powershell
.\run-groq.ps1 -Practice -Account learner
```

Practice mode executes generated C locally with your Windows permissions and can replace pending drafts, run tests, save answers and finalize authorized sessions. Execution timeouts do not sandbox generated code. Even public platform tests can persist state. Default discovery covers Easy, Medium and Hard in Weeks 1–12 excluding Week 8. Completed sets, quizzes, lab examinations and graded work are outside the practice scope.

Keep the launcher open. Run controls in a second PowerShell window using the same alias.

```powershell
.\run-groq.ps1 -Action dashboard -Account learner
.\run-groq.ps1 -Action pause -Account learner
.\run-groq.ps1 -Action resume -Account learner
.\run-groq.ps1 -Action retry -Account learner
.\run-groq.ps1 -Action stop -Account learner
.\run-groq.ps1 -Action report -Account learner
```

Pause takes effect at a checkpoint. Platform timers continue. Retry applies to a retained browser waiting for recovery. Stop closes the browser. Respect active session rules. After a process exits, use the startup command to resume from checkpoints.

## Architecture and behavior

| Component | Responsibility |
| --- | --- |
| PowerShell launcher, CLI and standalone supervisor | Select an alias, apply limits and handle controls |
| Browser, discovery and policy | Check tenant, account identity, exercise scope and permissions |
| Runner, extraction and editor | Read prompts, coordinate attempts and verify Monaco edits |
| Generator, Groq and compiler | Generate compact C, retry temporary provider failures and check visible cases locally |
| Results and navigation | Require fresh evaluations, verify saves and check final submission against View Report |
| Progress, dashboard and locks | Store SQLite checkpoints, best candidates, reports and per-account ownership |

A fresh 9/10 submission is recorded separately from full success and advances immediately. The default budget is one candidate plus five corrections, subject to time and set limits. After exhaustion the agent attempts to save the best draft and quit using a confirmation promising saved progress. It must verify exit before continuing. Ambiguous outcomes require reconciliation. The updated Quit workflow has been tested with browser fixtures only.

## Data and tests

The default account directory is `%LOCALAPPDATA%\Polymath-Agent\<alias>`. Keep it private. It contains login state, fingerprints, checkpoints, generated code and reports. Keep the local environment file, account manifests and backups out of version control and shared folders. Groq receives problem content, candidate code and selected diagnostics.

Run `npm test` for the regression suite. It uses temporary accounts, Chromium with Monaco, GCC and simulated provider responses. The scripts in `scripts/` are developer utilities for live diagnostics and are separate from the automated suite.
