#!/usr/bin/env node

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { afterEach, test } = require('node:test');

const {
  parseFrontmatter,
  extractSkillReferences,
  lintSkillContent,
  lintSkill,
} = require('./lib/skill-lint');

const VALIDATOR = path.join(__dirname, 'validate-skills.js');
const LINT_LIB = path.join(__dirname, 'lib', 'skill-lint.js');
const sandboxes = [];

const KNOWN = new Set(['test-driven-development', 'code-review-and-quality']);

function skillContent({
  name = 'sample-skill',
  description = 'Does something useful. Use when you need the sample behavior.',
  sections = ['## Overview', '## When to Use', '## Common Rationalizations', '## Red Flags', '## Verification'],
  body = '',
} = {}) {
  const sectionText = sections.map(h => `${h}\n\nContent.\n`).join('\n');
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# Title\n\n${sectionText}\n${body}`;
}

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skills-validate-skills-test-'));
  const scriptsDir = path.join(root, 'scripts');
  fs.mkdirSync(path.join(scriptsDir, 'lib'), { recursive: true });
  fs.copyFileSync(VALIDATOR, path.join(scriptsDir, 'validate-skills.js'));
  fs.copyFileSync(LINT_LIB, path.join(scriptsDir, 'lib', 'skill-lint.js'));
  sandboxes.push(root);
  return root;
}

function writeSkill(root, dirName, content) {
  const dir = path.join(root, 'skills', dirName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), content);
}

function runValidator(root) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'validate-skills.js')], {
    encoding: 'utf8',
  });
}

afterEach(() => {
  while (sandboxes.length > 0) {
    fs.rmSync(sandboxes.pop(), { recursive: true, force: true });
  }
});

// ─── parseFrontmatter ────────────────────────────────────────────────────────

test('parseFrontmatter extracts key/value pairs and strips quotes', () => {
  const fm = parseFrontmatter('---\nname: my-skill\ndescription: "Quoted value"\n---\n\nBody\n');
  assert.deepEqual(fm, { name: 'my-skill', description: 'Quoted value' });
});

test('parseFrontmatter returns null when no frontmatter block exists', () => {
  assert.equal(parseFrontmatter('# Just a heading\n\nBody text.\n'), null);
});

test('parseFrontmatter handles CRLF line endings', () => {
  const fm = parseFrontmatter('---\r\nname: crlf-skill\r\ndescription: Windows file\r\n---\r\nBody\r\n');
  assert.deepEqual(fm, { name: 'crlf-skill', description: 'Windows file' });
});

test('parseFrontmatter keeps values containing colons intact', () => {
  const fm = parseFrontmatter('---\nname: x\ndescription: Use when: always\n---\nBody\n');
  assert.equal(fm.description, 'Use when: always');
});

test('parseFrontmatter skips lines without a colon', () => {
  const fm = parseFrontmatter('---\nname: x\nnot a key value line\ndescription: y\n---\nBody\n');
  assert.deepEqual(fm, { name: 'x', description: 'y' });
});

// ─── extractSkillReferences ──────────────────────────────────────────────────

test('extractSkillReferences finds explicit cross-skill references', () => {
  const refs = extractSkillReferences(
    'First use the `test-driven-development` skill, then continue with `code-review-and-quality`.',
  );
  assert.deepEqual([...refs].sort(), ['code-review-and-quality', 'test-driven-development']);
});

test('extractSkillReferences ignores generic backtick strings', () => {
  const refs = extractSkillReferences('Run `npm install` and edit `package.json` to continue.');
  assert.equal(refs.size, 0);
});

test('extractSkillReferences dedupes repeated references', () => {
  const refs = extractSkillReferences(
    'Use the `test-driven-development` skill. Later, use the `test-driven-development` skill again.',
  );
  assert.equal(refs.size, 1);
});

// ─── lintSkillContent: frontmatter rules ─────────────────────────────────────

test('lintSkillContent passes a fully valid skill', () => {
  const { errors, warnings, exempt } = lintSkillContent('sample-skill', skillContent(), KNOWN);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.equal(exempt, false);
});

test('lintSkillContent errors on missing frontmatter and stops early', () => {
  const { errors } = lintSkillContent('sample-skill', '# No frontmatter here\n', KNOWN);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Missing or malformed YAML frontmatter/);
});

test('lintSkillContent errors when name is missing', () => {
  const content = `---\ndescription: Something. Use when needed.\n---\n\n${skillContent().split('---\n\n')[1]}`;
  const { errors } = lintSkillContent('sample-skill', content, KNOWN);
  assert.ok(errors.some(e => e.includes("missing required field: 'name'")));
});

test('lintSkillContent errors when name does not match directory', () => {
  const { errors } = lintSkillContent('other-dir', skillContent({ name: 'sample-skill' }), KNOWN);
  assert.ok(errors.some(e => e.includes("does not match directory name 'other-dir'")));
});

test('lintSkillContent errors on non-kebab-case directory names', () => {
  const { errors } = lintSkillContent('Bad_Name', skillContent({ name: 'Bad_Name' }), KNOWN);
  assert.ok(errors.some(e => e.includes('not lowercase-hyphen-separated')));
});

test('lintSkillContent errors when description is missing', () => {
  const content = `---\nname: sample-skill\n---\n\n${skillContent().split('---\n\n')[1]}`;
  const { errors } = lintSkillContent('sample-skill', content, KNOWN);
  assert.ok(errors.some(e => e.includes("missing required field: 'description'")));
});

test('lintSkillContent errors when description exceeds 1024 chars', () => {
  const description = `Use when testing. ${'x'.repeat(1024)}`;
  const { errors } = lintSkillContent('sample-skill', skillContent({ description }), KNOWN);
  assert.ok(errors.some(e => e.includes('exceeds the 1024-char limit')));
});

test('lintSkillContent errors when description lacks a when-to-use trigger', () => {
  const { errors } = lintSkillContent(
    'sample-skill',
    skillContent({ description: 'Formats code nicely.' }),
    KNOWN,
  );
  assert.ok(errors.some(e => e.includes("no 'when to use' trigger")));
});

test('lintSkillContent accepts "Use before …" trigger phrasing', () => {
  const { errors } = lintSkillContent(
    'sample-skill',
    skillContent({ description: 'Checks readiness. Use before shipping to production.' }),
    KNOWN,
  );
  assert.deepEqual(errors, []);
});

test('lintSkillContent rejects a description with only a negated trigger', () => {
  const { errors } = lintSkillContent(
    'sample-skill',
    skillContent({ description: "Formats code. Don't use when the file is generated." }),
    KNOWN,
  );
  assert.ok(errors.some(e => e.includes("no 'when to use' trigger")));
});

test('lintSkillContent accepts a positive trigger alongside a negated one', () => {
  const { errors } = lintSkillContent(
    'sample-skill',
    skillContent({
      description: 'Formats code. Use when editing source files. Do not use when the file is generated.',
    }),
    KNOWN,
  );
  assert.deepEqual(errors, []);
});

// ─── lintSkillContent: exemption guard ───────────────────────────────────────

test('lintSkillContent rejects self-declared exemptions from non-allowlisted skills', () => {
  const content = `---\nname: sample-skill\ndescription: Something. Use when needed.\ntype: meta\n---\n\n${skillContent().split('---\n\n')[1]}`;
  const { errors } = lintSkillContent('sample-skill', content, KNOWN);
  assert.ok(errors.some(e => e.includes('SECTION_EXEMPT_SKILLS allowlist')));
});

test('lintSkillContent exempts allowlisted skills from section checks', () => {
  const content = '---\nname: using-agent-skills\ndescription: Routes to skills. Use when starting a session.\n---\n\n# Meta\n\nNo standard sections here.\n';
  const { errors, exempt } = lintSkillContent('using-agent-skills', content, KNOWN);
  assert.deepEqual(errors, []);
  assert.equal(exempt, true);
});

// ─── lintSkillContent: required sections ─────────────────────────────────────

test('lintSkillContent errors on each missing required section', () => {
  const { errors } = lintSkillContent(
    'sample-skill',
    skillContent({ sections: ['## Overview', '## When to Use'] }),
    KNOWN,
  );
  assert.deepEqual(
    errors,
    [
      'Missing required section: ## Common Rationalizations',
      'Missing required section: ## Red Flags',
      'Missing required section: ## Verification',
    ],
  );
});

test('lintSkillContent ignores headings inside fenced code blocks', () => {
  const body = '```markdown\n## Verification\n```\n';
  const { errors } = lintSkillContent(
    'sample-skill',
    skillContent({
      sections: ['## Overview', '## When to Use', '## Common Rationalizations', '## Red Flags'],
      body,
    }),
    KNOWN,
  );
  assert.deepEqual(errors, ['Missing required section: ## Verification']);
});

// ─── lintSkillContent: cross-references ──────────────────────────────────────

test('lintSkillContent warns on dead cross-references but does not error', () => {
  const { errors, warnings } = lintSkillContent(
    'sample-skill',
    skillContent({ body: 'Then use the `nonexistent-skill` skill.\n' }),
    KNOWN,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, ['Dead cross-reference: `nonexistent-skill` is not a known skill']);
});

test('lintSkillContent accepts references to known skills', () => {
  const { warnings } = lintSkillContent(
    'sample-skill',
    skillContent({ body: 'Then use the `test-driven-development` skill.\n' }),
    KNOWN,
  );
  assert.deepEqual(warnings, []);
});

// ─── lintSkill (filesystem wrapper) ──────────────────────────────────────────

test('lintSkill reports missing SKILL.md', () => {
  const root = makeSandbox();
  fs.mkdirSync(path.join(root, 'skills', 'empty-skill'), { recursive: true });
  const { errors, warnings, exempt } = lintSkill('empty-skill', path.join(root, 'skills'), KNOWN);
  assert.deepEqual(errors, ['Missing SKILL.md']);
  assert.deepEqual(warnings, []);
  assert.equal(exempt, false);
});

test('lintSkill lints an on-disk skill', () => {
  const root = makeSandbox();
  writeSkill(root, 'disk-skill', skillContent({ name: 'disk-skill' }));
  const { errors } = lintSkill('disk-skill', path.join(root, 'skills'), KNOWN);
  assert.deepEqual(errors, []);
});

// ─── validate-skills.js CLI ──────────────────────────────────────────────────

test('CLI exits 0 and reports PASSED when all skills are valid', () => {
  const root = makeSandbox();
  writeSkill(root, 'alpha-skill', skillContent({ name: 'alpha-skill' }));
  writeSkill(root, 'beta-skill', skillContent({ name: 'beta-skill' }));

  const result = runValidator(root);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /2 skills checked — 0 error\(s\), 0 warning\(s\) — PASSED/);
});

test('CLI exits 1 and prints errors when a skill is invalid', () => {
  const root = makeSandbox();
  writeSkill(root, 'good-skill', skillContent({ name: 'good-skill' }));
  writeSkill(root, 'bad-skill', '# No frontmatter\n');

  const result = runValidator(root);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /ERROR: Missing or malformed YAML frontmatter/);
  assert.match(result.stdout, /FAILED/);
});

test('CLI exits 0 with warnings for dead cross-references', () => {
  const root = makeSandbox();
  writeSkill(
    root,
    'warn-skill',
    skillContent({ name: 'warn-skill', body: 'Then use the `unknown-skill` skill.\n' }),
  );

  const result = runValidator(root);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /WARN: {2}Dead cross-reference/);
  assert.match(result.stdout, /PASSED WITH WARNINGS/);
});

test('CLI exits 1 when the skills directory is missing', () => {
  const root = makeSandbox();
  const result = runValidator(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /skills directory not found/);
});

test('CLI validates cross-references against the sandbox skill set', () => {
  const root = makeSandbox();
  writeSkill(root, 'target-skill', skillContent({ name: 'target-skill' }));
  writeSkill(
    root,
    'source-skill',
    skillContent({ name: 'source-skill', body: 'Then use the `target-skill` skill.\n' }),
  );

  const result = runValidator(root);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /2 skills checked — 0 error\(s\), 0 warning\(s\) — PASSED/);
});
