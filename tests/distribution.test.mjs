import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { canonicalSkill, sha, stringify } from '../scripts/import-walletgate.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(root, 'package.json')));
const packName = version => `coinsagent-agent-auth-${version}.tgz`;
const releaseRef = 'refs/tags/v' + pkg.version;
let temporary, fixture, initial, alternate, next;

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'agent-auth-release-test-'));
  fixture = join(temporary, 'fixture');
  await mkdir(fixture);
  for (const file of ['.gitignore', 'LICENSE', 'README.md', 'CHANGELOG.md', 'package.json', 'package-lock.json',
    'compatibility.json', 'src', 'vendor', 'skills', 'scripts']) {
    await cp(join(root, file), join(fixture, file), { recursive: true });
  }
  await git('init', '--quiet');
  await git('add', '.');
  await git('-c', 'user.name=Release Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'candidate');
  await git('tag', 'v' + pkg.version);
  const output = join(temporary, 'release');
  const prepared = await run(process.execPath, ['scripts/release.mjs', 'prepare', output, releaseRef], { cwd: fixture });
  initial = join(output, 'agent-auth-' + pkg.version + '.tgz');
  // A second compatible, local fixture version exercises actual npm upgrade and rollback.
  const segments = pkg.version.split('.').map(Number);
  next = [...segments.slice(0, 2), segments[2] + 1].join('.');
  const compatibilityFile = join(fixture, 'compatibility.json');
  const compatibility = JSON.parse(await readFile(compatibilityFile));
  for (const key of ['cli', 'skill', 'release']) compatibility[key] = next;
  await writeFile(compatibilityFile, stringify(compatibility));
  await writeFile(join(fixture, 'package.json'), stringify({ ...pkg, version: next }));
  const skill = await canonicalSkill(join(fixture, 'vendor/walletgate'), next);
  for (const [path, text] of Object.entries(skill)) await writeFile(join(fixture, 'skills/agent-auth', path), text);
  await run('npm', ['pack', '--pack-destination', temporary], { cwd: fixture });
  alternate = join(temporary, packName(next));
  await git('reset', '--hard', 'HEAD');
  assert.match(prepared.stdout.trim(), /^[a-f0-9]{64}$/);
});

after(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true });
});

function git(...args) {
  return run('git', args, { cwd: fixture });
}

function install(prefix, artifact) {
  return run('npm', ['install', '--prefix', prefix, '--ignore-scripts', '--offline', '--no-audit', '--no-fund', artifact], { cwd: temporary });
}

async function isolatedClient(label, callback) {
  const workspace = join(temporary, label, 'workspace');
  const prefix = join(temporary, label, 'npm');
  const home = join(temporary, label, 'home');
  const state = join(temporary, label, 'persistent-state');
  for (const path of [workspace, prefix, home]) await mkdir(path, { recursive: true });
  await writeFile(join(workspace, 'package.json'), '{}');
  const env = { ...process.env, HOME: home, AGENT_AUTH_ORIGIN: '', XDG_STATE_HOME: state, OPENCLAW_STATE_DIR: '' };
  const bin = join(prefix, 'node_modules/.bin/agent-auth');
  await install(prefix, initial);
  const cli = (...args) => run(bin, args, { cwd: workspace, env });
  await callback({ cli, state, prefix, workspace, home, bin, env });
}

test('npm package installs in a source-free prefix and sets up each runtime and scope explicitly', async () => {
  await isolatedClient('clean-client', async ({ cli, workspace, home, state }) => {
    assert.equal((await cli('--version')).stdout.trim(), pkg.version);
    await assert.rejects(cli('doctor', '--skill-version', '0.0.0'), /matching reviewed versions/);
    for (const [agent, personal, project] of [
      ['codex', '.agents/skills', '.agents/skills'],
      ['claude-code', '.claude/skills', '.claude/skills'],
      ['openclaw', '.openclaw/skills', 'skills'],
    ]) {
      for (const [scope, path] of [['user', join(home, personal)], ['project', join(workspace, project)]]) {
        const args = ['setup', 'skills', '--agent', agent, '--scope', scope];
        const first = JSON.parse((await cli(...args)).stdout);
        assert.equal(first.skill_path, join(path, 'agent-auth'));
        assert.equal(first.skill_changed, true);
        assert.equal(JSON.parse((await cli(...args)).stdout).skill_changed, false);
        assert.ok((await readFile(join(first.skill_path, 'SKILL.md'), 'utf8')).includes('version: "' + pkg.version + '"'));
      }
    }
    await assert.rejects(stat(join(state, 'walletgate', 'agent-runtime.json')), { code: 'ENOENT' });
    const skill = join(home, '.claude/skills/agent-auth');
    await writeFile(join(skill, 'custom.txt'), 'keep this');
    await assert.rejects(cli('setup', 'skills', '--agent', 'claude-code', '--scope', 'user'), /unrelated or modified/);
    assert.equal(await readFile(join(skill, 'custom.txt'), 'utf8'), 'keep this');
    await assert.rejects(cli('setup', 'skills', '--agent', 'unsupported', '--scope', 'user'), /Choose --agent/);
  });
});

test('upgrade, rollback, and uninstall/reinstall preserve issuer, wallet, and skill compatibility', async () => {
  let origin;
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({
      issuer: origin + '/api/auth',
      token_endpoint: origin + '/api/auth/oauth2/token',
      revocation_endpoint: origin + '/api/auth/oauth2/revoke',
      grant_types_supported: ['urn:walletgate:oauth:grant-type:wallet-session'],
    }));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + server.address().port;
    await isolatedClient('lifecycle-client', async ({ cli, state, prefix, workspace }) => {
      const setup = ['setup', 'skills', '--agent', 'codex', '--scope', 'project'];
      const identity = JSON.parse((await cli('init', '--origin', origin)).stdout);
      assert.equal(identity.issuer, origin + '/api/auth');
      const wallet = join(state, 'walletgate', 'agent-auth', 'identity.json');
      const fingerprint = sha(await readFile(wallet));
      await cli(...setup);
      await install(prefix, alternate);
      await assert.rejects(cli('doctor', '--skill-version', pkg.version), /matching reviewed versions/);
      await cli(...setup);
      const skill = join(workspace, '.agents/skills/agent-auth/SKILL.md');
      assert.ok((await readFile(skill, 'utf8')).includes('version: "' + next + '"'));
      assert.deepEqual(JSON.parse((await cli('identity')).stdout), identity);
      await install(prefix, initial);
      await cli(...setup);
      assert.ok((await readFile(skill, 'utf8')).includes('version: "' + pkg.version + '"'));
      await run('npm', ['uninstall', '--offline', '--ignore-scripts', '--prefix', prefix, pkg.name], { cwd: workspace });
      await rm(join(workspace, '.agents/skills/agent-auth'), { recursive: true });
      assert.equal(sha(await readFile(wallet)), fingerprint);
      await install(prefix, initial);
      assert.deepEqual(JSON.parse((await cli('identity')).stdout), identity);
      assert.equal(sha(await readFile(wallet)), fingerprint);
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('publication verification is bound to the reviewed manifest, exact tag and artifact bytes', async () => {
  const directory = join(temporary, 'release');
  const digest = sha(await readFile(join(directory, 'release-manifest.json')));
  const verify = (selected, ref) =>
    run(process.execPath, ['scripts/release.mjs', 'verify', directory, selected, ref], { cwd: fixture });
  await verify(digest, releaseRef);
  await assert.rejects(verify(digest, 'refs/heads/main'), /release ref/);
  await assert.rejects(verify('f'.repeat(64), releaseRef), /differs/);
  const file = join(directory, 'release-notes.md');
  const original = await readFile(file);
  try {
    await writeFile(file, 'substituted');
    await assert.rejects(verify(digest, releaseRef), /artifact digest mismatch/);
  } finally {
    await writeFile(file, original);
  }
});

test('builds and installs a private tarball using npm URL installation with a cold cache', async () => {
  const requests = [];
  const tarball = await readFile(initial);
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.url !== '/releases/download/v' + pkg.version + '/agent-auth-' + pkg.version + '.tgz') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': tarball.length }).end(tarball);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const prefix = join(temporary, 'url-install');
    const origin = 'http://127.0.0.1:' + server.address().port;
    await mkdir(prefix);
    const userConfig = join(prefix, 'empty-npm-userconfig');
    const globalConfig = join(prefix, 'empty-npm-globalconfig');
    await Promise.all([writeFile(userConfig, ''), writeFile(globalConfig, '')]);
    const assetPath = '/releases/download/v' + pkg.version + '/agent-auth-' + pkg.version + '.tgz';
    await run('npm', ['install', '--prefix', prefix, '--cache', join(prefix, 'cold-cache'), '--ignore-scripts',
      '--no-audit', '--no-fund', '--no-update-notifier', '--userconfig', userConfig, '--globalconfig', globalConfig,
      '--registry', origin, origin + assetPath],
    { cwd: temporary, env: { PATH: process.env.PATH, HOME: prefix } });
    assert.ok(requests.length > 0);
    assert.deepEqual([...new Set(requests)], [assetPath]);
    const metadata = JSON.parse(await readFile(join(prefix, 'node_modules', pkg.name, 'package.json')));
    assert.equal(metadata.private, true);
    assert.equal(Object.hasOwn(metadata, 'dependencies'), false);
    assert.equal((await run(join(prefix, 'node_modules/.bin/agent-auth'), ['--version'])).stdout.trim(), pkg.version);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('pinned Skills CLI installs reviewed Git tag and commit content without Agent Auth on PATH', async () => {
  const home = join(temporary, 'skill-only-home');
  const workspace = join(temporary, 'skill-only-workspace');
  await Promise.all([mkdir(home), mkdir(workspace)]);
  const compatibility = JSON.parse(await readFile(join(fixture, 'compatibility.json')));
  const env = {
    HOME: home, PATH: process.env.PATH, DISABLE_TELEMETRY: '1', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'url.file://' + fixture + '.insteadOf',
    GIT_CONFIG_VALUE_0: 'https://github.com/CoinsAgent/agent-auth.git',
    GIT_CONFIG_KEY_1: 'protocol.file.allow', GIT_CONFIG_VALUE_1: 'always',
  };
  const { stdout: commit } = await git('rev-parse', 'HEAD');
  for (const [ref, agent, skillRoot, ...scope] of [
    ['v' + pkg.version, 'codex', join(home, '.agents/skills'), '--global'],
    [commit.trim(), 'claude-code', join(workspace, '.claude/skills')],
    [commit.trim(), 'openclaw', join(workspace, 'skills')],
  ]) {
    await run('npm', ['exec', '--yes', '--ignore-scripts', '--package=skills@' + compatibility.skillsInstaller,
      '--', 'skills', 'add', 'CoinsAgent/agent-auth@' + ref, '--skill', 'agent-auth', '--agent', agent,
      '--copy', '--yes', ...scope], { cwd: workspace, env, timeout: 120_000 });
    for (const path of ['SKILL.md', 'LICENSE', 'references/workflow.md']) {
      assert.deepEqual(await readFile(join(skillRoot, 'agent-auth', path)),
        await readFile(join(fixture, 'skills/agent-auth', path)));
    }
  }
  await assert.rejects(stat(join(home, '.local/state/walletgate')), { code: 'ENOENT' });
});

test('npm exec verifies the tarball and installs the CLI and skill for each explicit target and scope', async () => {
  const prefix = join(temporary, 'onboarding-prefix');
  const home = join(temporary, 'onboarding-home');
  const workspace = join(temporary, 'onboarding-workspace');
  const state = join(temporary, 'onboarding-wallet-state');
  await Promise.all([mkdir(prefix), mkdir(home), mkdir(workspace)]);
  const env = { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: state, npm_config_prefix: prefix };
  const digest = sha(await readFile(initial));
  const onboard = args => run('npm', ['exec', '--yes', '--ignore-scripts', '--package=' + initial, '--',
    'agent-auth', 'setup', ...args],
  { cwd: workspace, env, timeout: 120_000 });
  await assert.rejects(onboard(['--agent', 'codex', '--global', '--tarball', initial, '--sha256', 'a'.repeat(64)]),
    /tarball digest mismatch/i);
  await assert.rejects(stat(join(prefix, 'bin/agent-auth')), { code: 'ENOENT' });

  const installed = join(prefix, 'bin/agent-auth');
  for (const [agent, personal, project] of [
    ['codex', '.agents/skills', '.agents/skills'],
    ['claude-code', '.claude/skills', '.claude/skills'],
    ['openclaw', '.openclaw/skills', 'skills'],
  ]) {
    for (const [skillRoot, ...scope] of [
      [join(home, personal), '--global'], [join(workspace, project), '--scope', 'project'],
    ]) {
      const selection = ['--agent', agent, ...scope];
      const result = JSON.parse((await onboard([...selection, '--tarball', initial, '--sha256', digest])).stdout);
      assert.equal(result.cli_changed, true);
      assert.equal(result.skill_path, join(skillRoot, 'agent-auth'));
      assert.equal(result.skill_changed, true);
      assert.deepEqual(await readFile(join(result.skill_path, 'SKILL.md')),
        await readFile(join(fixture, 'skills/agent-auth/SKILL.md')));
      assert.equal((await run(installed, ['--version'], { cwd: workspace, env })).stdout.trim(), pkg.version);
      const repeat = JSON.parse((await run(installed, ['setup', ...selection], { cwd: workspace, env })).stdout);
      assert.equal(repeat.cli_changed, false);
      assert.equal(repeat.skill_changed, false);
    }
  }
  await assert.rejects(stat(state), { code: 'ENOENT' });
});
