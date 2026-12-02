/**
 * The generated `cordis.patch.yml` is the artifact a DSH upgrade makes stale.
 *
 * `tools/gen-preset.mjs` slices the shipped `preset-standard` list out of a
 * release and re-emits it with the `codemode` row appended, so every row this
 * preset omits is a capability a codemode session silently loses: a preset's
 * child list is replaced wholesale, never merged. These checks pin the rows an
 * upgrade has to be noticed through, and prove that the one value this project
 * rewrites — the `skill-filesystem` skill directory — survives the rewrite in
 * both directions: it finds the bundled `dsh-doc` skill where it exists, and it
 * degrades to "no extra root" rather than throwing where it does not.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SCHEMA, Type, load } from 'js-yaml';

const HERE = dirname(fileURLToPath(import.meta.url));
const PATCH = join(HERE, '..', 'cordis.patch.yml');

/** The Loader's `!!js` tag: a scalar whose text is evaluated later, at mount time. */
const JsExpression = new Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  construct: (text) => ({ __jsExpr: text }),
});

const composed = load(readFileSync(PATCH, 'utf8'), { schema: DEFAULT_SCHEMA.extend([JsExpression]) });
const preset = composed[0].insert[0];
const plugins = preset.config.plugins;
const topLevel = plugins.filter((row) => typeof row.id === 'string');
const byId = Object.fromEntries(topLevel.map((row) => [row.id, row]));

/** Evaluate one `!!js` value the way the Loader does: `with (ctx) eval (expr)`. */
function evaluate(expression, scope = {}) {
  // eslint-disable-next-line no-new-func
  return new Function('ctx', `with (ctx) { return eval (${JSON.stringify(expression)}) }`)(scope);
}

test('the patch inserts exactly the codemode preset declaration', () => {
  assert.equal(composed.length, 1);
  assert.deepEqual(Object.keys(composed[0]), ['insert']);
  assert.equal(composed[0].insert.length, 1);
  assert.equal(preset.id, 'preset-codemode');
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset');
  assert.equal(preset.config.id, 'codemode');
  assert.equal(preset.config.order, 9, 'order keeps the preset below the shipped ones');
  assert.ok(preset.config.name.length > 0);
  assert.ok(preset.config.description.length > 0);
});

test('the plugin list mirrors the standard composition plus this package', () => {
  const ids = topLevel.map((row) => row.id);
  assert.equal(new Set(ids).size, ids.length, 'row ids must be unique');
  assert.equal(ids.at(-1), 'codemode', 'this package must be the last row');
  assert.equal(byId.codemode.name, 'dsh-codemode');
  // Rows a codemode session would lose if the generator stopped picking them up.
  for (const id of [
    'persona', 'agent-instructions', 'time-context', 'tool-fs', 'tool-fs-search',
    'tool-jobs', 'tool-schedule', 'skill-filesystem', 'tool-skill', 'tool-goal',
    'planning', 'compaction', 'delegation', 'tool-ask-user', 'tool-todo', 'tool-web',
    'present', 'tool-office', 'tool-plugin-manager', 'tool-plugin-market',
  ]) {
    assert.ok(ids.includes(id), `row "${id}" is missing from the preset`);
  }
  // 0.2.2 dropped this package from the base and web-app graphs; a row naming an
  // uninstalled package fails the whole preset activation, not just that row.
  assert.equal(ids.includes('tool-presentation'), false);
});

test('the delegation group keeps the shipped subagent behavior', () => {
  const delegation = byId.delegation.config;
  const control = delegation.find((row) => row.id === 'tool-subagent-control');
  assert.equal(control.name, '@deepseek-ai/dsh-tool-subagent-control');
  // Shipped since 0.2.2-rc.1: interrupt_agent is off, and a preset that lists its
  // own child rows must restate it.
  assert.equal(control.config?.interrupt, false);
  const subagent = delegation.find((row) => row.id === 'tool-subagent');
  assert.equal(subagent.config.toolName, 'subagent');
});

test('this package\'s row carries the transport and masking configuration', () => {
  const config = byId.codemode.config;
  assert.equal(config.runToolName, 'code_run', 'run_code is reserved by the registry');
  assert.equal(config.nativeScope, true);
  assert.deepEqual(config.hiddenPrefixes, ['mcp__']);
  assert.equal(config.guard, true);
  assert.equal(config.sdkSection, true);
  assert.equal(config.metaTools.length, 4);
});

test('the skill directory is deployment-independent, not baseUrl-anchored', () => {
  const skillDirs = byId['skill-filesystem'].config.customSkillDirs;
  assert.equal(Array.isArray(skillDirs), true);
  assert.equal(skillDirs.length, 1);
  const [entry] = skillDirs;
  assert.equal(typeof entry.__jsExpr, 'string', 'the value must stay a loader expression');
  // The shipped value anchors on the declaring file, which an installed bundle
  // cannot resolve; this one has to fall back to the deployment itself.
  assert.match(entry.__jsExpr, /DSH_INSTALL_DIR/);
});

test('the skill expression finds dsh-doc where the deployment has it', () => {
  const root = mkdtempSync(join(tmpdir(), 'codemode-skills-'));
  const install = join(root, 'node_modules', '@deepseek-ai', 'dsh');
  const skills = join(dirname(install), 'dsh-agent-preset', 'skills');
  mkdirSync(join(skills, 'dsh-doc'), { recursive: true });
  const previous = process.env.DSH_INSTALL_DIR;
  process.env.DSH_INSTALL_DIR = install;
  try {
    const value = evaluate(byId['skill-filesystem'].config.customSkillDirs[0].__jsExpr, {
      baseUrl: 'file:///nowhere/cordis.patch.yml',
    });
    assert.deepEqual(value, [skills]);
  } finally {
    if (previous === undefined) delete process.env.DSH_INSTALL_DIR;
    else process.env.DSH_INSTALL_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('the skill expression degrades to no extra root instead of throwing', () => {
  const previous = process.env.DSH_INSTALL_DIR;
  delete process.env.DSH_INSTALL_DIR;
  try {
    // A profile-anchored baseUrl, which is what an installed bundle sees.
    const value = evaluate(byId['skill-filesystem'].config.customSkillDirs[0].__jsExpr, {
      baseUrl: 'file:///nowhere/node_modules/dsh-codemode/cordis.patch.yml',
    });
    assert.deepEqual(value, []);
  } finally {
    if (previous !== undefined) process.env.DSH_INSTALL_DIR = previous;
  }
});
