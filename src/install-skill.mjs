import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const locations = {
  codex: { user: '.agents/skills', project: '.agents/skills' },
  'claude-code': { user: '.claude/skills', project: '.claude/skills' },
  openclaw: { user: '.openclaw/skills', project: 'skills' },
};
const references = ['SKILL.md', 'LICENSE', 'references/workflow.md'];
const stateFile = '.agent-auth-install.json';
const sha = value => createHash('sha256').update(value).digest('hex');
const info = path => lstat(path).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
});

function location(agent, scope) {
  if (!Object.hasOwn(locations, agent) || !['user', 'project'].includes(scope)) {
    throw new Error('Choose --agent codex, claude-code or openclaw and --scope user or project.');
  }
  if (agent === 'openclaw' && scope === 'user' && process.env.OPENCLAW_STATE_DIR) {
    const state = process.env.OPENCLAW_STATE_DIR;
    if (!isAbsolute(state)) throw new Error('Use an absolute OPENCLAW_STATE_DIR.');
    return join(state, 'skills');
  }
  return join(scope === 'user' ? homedir() : process.cwd(), locations[agent][scope]);
}

async function directories(path) {
  for (let current = path; current !== dirname(current); current = dirname(current)) {
    const stat = await info(current);
    if (stat && !stat.isDirectory()) throw new Error('Skill installation refuses non-directories and symlinks.');
  }
}

async function verifyExisting(destination, content) {
  await directories(destination);
  if (!await info(destination)) return false;
  const entries = (await readdir(destination)).sort().join(',');
  const reference = join(destination, 'references');
  await directories(reference);
  if (!['LICENSE,SKILL.md,references', '.agent-auth-install.json,LICENSE,SKILL.md,references'].includes(entries) ||
      !await info(reference) || (await readdir(reference)).join(',') !== 'workflow.md') {
    throw new Error('An unrelated or modified agent-auth skill is already installed. Choose a different scope or move it explicitly.');
  }

  const files = {};
  for (const path of references) {
    const file = join(destination, path);
    if (!(await info(file))?.isFile()) throw new Error('Skill installation refuses unexpected files and symlinks.');
    files[path] = sha(await readFile(file));
  }
  if (references.every(path => files[path] === sha(content[path]))) return true;

  let marker;
  const markerPath = join(destination, stateFile);
  if ((await info(markerPath))?.isFile()) {
    try { marker = JSON.parse(await readFile(markerPath, 'utf8')); } catch { /* handled below */ }
  }
  if (!references.every(path => marker?.schema === 1 && marker.files?.[path] === files[path])) {
    throw new Error('An unrelated or modified agent-auth skill is already installed. Choose a different scope or move it explicitly.');
  }
  return false;
}

export async function installSkill(root, options, pkg) {
  const directory = resolve(location(options.agent, options.scope));
  const destination = join(directory, 'agent-auth');
  const content = Object.fromEntries(await Promise.all(references.map(async path =>
    [path, await readFile(new URL('skills/agent-auth/' + path, root))])));

  await directories(directory);
  await mkdir(directory, { recursive: true });
  const lock = join(directory, '.agent-auth-installing');
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another Agent Auth setup is active or was interrupted in this skills directory.');
    throw error;
  }
  const backup = join(directory, '.agent-auth-previous');
  try {
    if (await info(backup)) throw new Error('Agent Auth setup found a retained backup. Inspect it before retrying.');
    const already = await verifyExisting(destination, content);
    if (options['install-cli']) {
      const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' });
      if (npm.status !== 0 || Number(npm.stdout.trim().split('.')[0]) < 10) {
        throw new Error('Install npm >=10 and make it executable on PATH.');
      }
      const install = spawnSync('npm', ['install', '--global', '--ignore-scripts', '--no-audit', '--no-fund',
        '--registry=https://registry.npmjs.org', pkg.name + '@' + pkg.version], { stdio: 'ignore' });
      if (install.status !== 0) throw new Error('Could not install the selected CLI version globally. Check the pinned release and your npm prefix.');
    }
    if (!already) {
      const stage = await mkdtemp(join(lock, 'stage-'));
      await mkdir(join(stage, 'references'));
      for (const path of references) await writeFile(join(stage, path), content[path]);
      await writeFile(join(stage, stateFile), JSON.stringify({
        schema: 1, version: pkg.version,
        files: Object.fromEntries(references.map(path => [path, sha(content[path])])),
      }) + '\n');
      const replacing = Boolean(await info(destination));
      if (replacing) await rename(destination, backup);
      try {
        await rename(stage, destination);
      } catch (error) {
        if (replacing) await rename(backup, destination);
        throw error;
      }
      if (replacing) await rm(backup, { recursive: true });
    }
    return { skill_path: destination, scope: options.scope, runtime: options.agent, skill_changed: !already };
  } finally {
    await rm(lock, { recursive: true });
  }
}
