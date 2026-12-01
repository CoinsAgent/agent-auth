import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifiedGitHubTarball, verifiedLocalTarball } from './release-source.mjs';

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

function runNpm(args, error, options = {}) {
  const result = spawnSync('npm', args, {
    encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'ignore'], ...options,
  });
  if (result.status !== 0) throw new Error(error);
  return result.stdout.trim();
}

function requireNpm() {
  const version = runNpm(['--version'], 'Install npm >=10 and make it executable on PATH.');
  if (Number(version.split('.')[0]) < 10) throw new Error('Install npm >=10 and make it executable on PATH.');
}

async function samePackage(directory, root, pkg) {
  try {
    const matches = await Promise.all(['package.json', ...pkg.files].map(async file =>
      (await readFile(join(directory, file))).equals(await readFile(new URL(file, root)))));
    return matches.every(Boolean);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function installCli(root, options, pkg, compatibility) {
  const globalRoot = runNpm(['root', '--global'], 'Could not resolve the user npm installation prefix.');
  if (!options.tarball && !options.sha256 && await samePackage(join(globalRoot, pkg.name), root, pkg)) return false;

  const content = options.tarball || options.sha256 ?
    await verifiedLocalTarball(options.tarball, options.sha256) :
    await verifiedGitHubTarball(pkg.version, compatibility.walletgate.sourceCommit);
  const staging = await mkdtemp(join(tmpdir(), 'agent-auth-cli-'));
  try {
    const tarball = join(staging, 'agent-auth-' + pkg.version + '.tgz');
    await writeFile(tarball, content, { mode: 0o600 });
    const install = ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'];
    runNpm([...install, '--prefix', staging, tarball], 'Could not inspect the selected CLI tarball.');
    if (!await samePackage(join(staging, 'node_modules', pkg.name), root, pkg)) {
      throw new Error('The selected tarball does not match this Agent Auth CLI and skill.');
    }
    runNpm([...install, '--global', tarball], 'Could not install the selected CLI. Check the user-writable npm prefix.');
    return true;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function stageSkill(root, lock, options, content, compatibility) {
  const project = await mkdtemp(join(lock, 'skill-'));
  const userConfig = join(project, '.npm-user');
  const globalConfig = join(project, '.npm-global');
  await Promise.all([writeFile(userConfig, ''), writeFile(globalConfig, '')]);
  const env = { ...process.env, DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' };
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'OPENCLAW_STATE_DIR']) delete env[name];
  // The skill in the verified CLI tarball matches the selected GitHub ref. Stage
  // its installation with the pinned installer before touching the real target.
  const input = fileURLToPath(new URL('skills/agent-auth/', root));
  runNpm(['exec', '--yes', '--ignore-scripts', '--userconfig=' + userConfig,
    '--globalconfig=' + globalConfig, '--registry=https://registry.npmjs.org',
    '--package=skills@' + compatibility.skillsInstaller, '--',
    'skills', 'add', input, '--skill', 'agent-auth', '--agent', options.agent, '--copy', '--yes'],
  'The pinned Skills installer could not prepare the matching Agent Auth skill.', { cwd: project, env });
  const installed = pathToFileURL(join(project, locations[options.agent].project, 'agent-auth') + '/');
  const result = {};
  for (const file of references) {
    const item = new URL(file, installed);
    if (!(await lstat(item)).isFile()) throw new Error('The pinned Skills installer did not produce the reviewed files.');
    result[file] = await readFile(item);
    if (!content[file].equals(result[file])) throw new Error('The installed skill differs from the reviewed skill.');
  }
  return result;
}

export async function installSkill(root, options, pkg, compatibility) {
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
  let cliChanged = false;
  try {
    if (await info(backup)) throw new Error('Agent Auth setup found a retained backup. Inspect it before retrying.');
    const already = await verifyExisting(destination, content);
    if (!already || options['install-cli']) requireNpm();
    if (options['install-cli']) cliChanged = await installCli(root, options, pkg, compatibility);
    if (!already) {
      const verified = await stageSkill(root, lock, options, content, compatibility);
      const stage = await mkdtemp(join(lock, 'stage-'));
      await mkdir(join(stage, 'references'));
      for (const path of references) await writeFile(join(stage, path), verified[path]);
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
    return { skill_path: destination, scope: options.scope, runtime: options.agent, skill_changed: !already, cli_changed: cliChanged };
  } catch (error) {
    if (cliChanged) throw new Error('The CLI was installed but skill setup is incomplete. Check the selected Skills installer and destination, then retry setup.', { cause: error });
    throw error;
  } finally {
    await rm(lock, { recursive: true });
  }
}
