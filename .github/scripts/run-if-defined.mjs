#!/usr/bin/env node
// Runs a root package.json script only if it, and the workspace script it
// delegates to, actually exist. Missing scripts are reported as a GitHub
// warning (and in the job summary) and the step passes, so CI stays green
// while a team's suite is still pending, and turns into a real gate the
// moment the script lands. A script that exists and fails still fails.
//
//   node .github/scripts/run-if-defined.mjs test:integration
//
// Set REQUIRE_SCRIPTS=true to turn "missing" into a hard failure.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const name = process.argv[2];
if (!name) {
  console.error('usage: run-if-defined.mjs <root-script>');
  process.exit(2);
}

const root = process.cwd();
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

function workspacePackages() {
  const dirs = ['apps', 'packages']
    .flatMap((d) =>
      existsSync(path.join(root, d))
        ? readdirSync(path.join(root, d)).map((p) => path.join(root, d, p))
        : [],
    )
    .concat([path.join(root, 'evals')]);
  const byName = new Map();
  for (const dir of dirs) {
    const pj = path.join(dir, 'package.json');
    if (existsSync(pj)) byName.set(readJson(pj).name, { dir, pkg: readJson(pj) });
  }
  return byName;
}

function pending(reason) {
  const msg = `Skipping \`pnpm ${name}\`: ${reason}. This step becomes a real gate once the script exists.`;
  console.log(`::warning title=pending script ${name}::${msg}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- :hourglass: ${msg}\n`);
  }
  process.exit(process.env.REQUIRE_SCRIPTS === 'true' ? 1 : 0);
}

const rootScript = readJson(path.join(root, 'package.json')).scripts?.[name];
if (!rootScript) pending('no such script in the root package.json');

const m = rootScript.match(/pnpm\s+(?:--filter|-F)\s+(\S+)\s+(?:run\s+)?(\S+)/);
if (m) {
  const [, filter, target] = m;
  const ws = workspacePackages().get(filter);
  if (!ws) pending(`workspace package ${filter} does not exist`);
  if (!ws.pkg.scripts?.[target]) {
    pending(`${filter} has no "${target}" script (root script is \`${rootScript}\`)`);
  }
}

const res = spawnSync('pnpm', ['run', name], { stdio: 'inherit', shell: true });
process.exit(res.status ?? 1);
