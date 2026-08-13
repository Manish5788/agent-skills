'use strict';
/**
 * frontmatter.js — shared YAML-style frontmatter parsing.
 *
 * Single source of truth for the frontmatter format used across the repo's
 * tooling: SKILL.md files (scripts/lib/skill-lint.js, scripts/run-evals.js)
 * and .claude/commands/*.md slash commands (scripts/validate-commands.js).
 *
 * Only flat `key: value` pairs are supported — this is not a YAML parser.
 * Values are stripped of surrounding quotes.
 */

// A frontmatter block is a `---` fence at the very top of the file, closed by
// another `---` fence followed by a newline or end-of-file.
const FRONTMATTER_BLOCK = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Parse YAML-style frontmatter from the top of a markdown file.
 * Returns a key→value object, or null if no frontmatter block found.
 */
function parseFrontmatter(content) {
  const match = content.match(FRONTMATTER_BLOCK);
  if (!match) return null;

  const result = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key   = line.slice(0, colonIdx).trim();
    const value = line.slice(colonIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key) result[key] = value;
  }
  return result;
}

module.exports = { parseFrontmatter };
