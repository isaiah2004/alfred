#!/usr/bin/env node
// Secret scanner used by the pre-commit hook and CI.
// Runs gitleaks when it is installed; always runs a built-in pattern scan as well,
// so the check works on machines without gitleaks.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

const mode = process.argv.includes('--all') ? 'all' : 'staged';

const PATTERNS = [
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI key', /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{30,}/],
  ['AWS access key', /AKIA[0-9A-Z]{16}/],
  ['Slack token', /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Bearer JWT', /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];
const FORBIDDEN_FILES = [/^\.env$/, /(^|\/)\.env\.(?!example$)[^/]+$/, /api-key\.txt$/, /env\.download$/];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

const files = (mode === 'all' ? git(['ls-files']) : git(['diff', '--cached', '--name-only', '--diff-filter=ACM']))
  .split('\n').map((s) => s.trim()).filter(Boolean);

const problems = [];
for (const f of files) {
  if (FORBIDDEN_FILES.some((re) => re.test(f))) problems.push(`${f}: file must never be committed`);
  if (f.endsWith('scripts/secret-scan.mjs')) continue; // the patterns themselves
  let text;
  try {
    text = mode === 'all' ? readFileSync(f, 'utf8') : git(['show', `:${f}`]);
  } catch { continue; }
  if (text.includes('\u0000')) continue; // binary
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const [name, re] of PATTERNS) if (re.test(line)) problems.push(`${f}:${i + 1}: looks like a ${name}`);
  });
}

const gl = spawnSync('gitleaks', ['version'], { encoding: 'utf8' });
if (gl.status === 0) {
  const args = mode === 'all' ? ['detect', '--no-banner', '--redact', '-v'] : ['protect', '--staged', '--no-banner', '--redact'];
  const r = spawnSync('gitleaks', args, { stdio: 'inherit' });
  if (r.status !== 0) problems.push('gitleaks reported findings');
} else if (existsSync('.git')) {
  console.error('secret-scan: gitleaks not installed, using built-in patterns only');
}

if (problems.length) {
  console.error('secret-scan: BLOCKED\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.error(`secret-scan: ok (${files.length} files)`);
