#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { installSkill } from './install-skill.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root));
const pkg = JSON.parse(await read('package.json'));
const compatibility = JSON.parse(await read('compatibility.json'));

function usage() {
  console.log(`Agent Auth ${pkg.version}

  agent-auth doctor [--origin ORIGIN] [--skill-version VERSION]
  agent-auth setup --agent codex|claude-code|openclaw --global|--scope project
  agent-auth setup skills --agent codex|claude-code|openclaw --global|--scope project
  Setup can install a reviewed local tarball with --tarball PATH --sha256 DIGEST.
  agent-auth init --origin ORIGIN
  agent-auth identity | login | token | request-id | iat | create | list | get | update | delete | logout

Use a trusted WalletGate issuer. AGENT_AUTH_ORIGIN may supply a pre-provisioned origin for init.
Exact registration, scope and deletion options are documented in the Agent Auth skill.`);
}

function prerequisites() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (process.platform !== 'linux' || major < 22 || (major === 22 && minor < 22)) {
    throw new Error('Agent Auth requires headless Linux and Node.js >=22.22.0.');
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Unset NODE_TLS_REJECT_UNAUTHORIZED=0 before using Agent Auth.');
  }
  if (spawnSync('flock', ['--version'], { stdio: 'ignore' }).status !== 0) {
    throw new Error('Install util-linux flock and make it executable on PATH.');
  }
}

async function walletgate() {
  const location = 'vendor/walletgate/';
  const manifestContent = await read(location + 'manifest.json');
  if (createHash('sha256').update(manifestContent).digest('hex') !== compatibility.walletgate.manifestSha256) {
    throw new Error('WalletGate manifest digest mismatch. Reinstall the reviewed package version.');
  }
  const manifest = JSON.parse(manifestContent);
  const binary = location + 'agent-cli.mjs';
  if (createHash('sha256').update(await read(binary)).digest('hex') !== manifest.files['agent-cli.mjs']) {
    throw new Error('WalletGate CLI artifact digest mismatch. Reinstall the reviewed package version.');
  }
  return import(new URL(binary, root));
}

async function main([command, ...args]) {
  if (command === '--version' || command === 'version') return console.log(pkg.version);
  if (!command || command === 'help' || command === '--help') return usage();
  prerequisites();
  if (command === 'doctor') {
    const { values } = parseArgs({ args, options: { origin: { type: 'string' }, 'skill-version': { type: 'string' } } });
    if (values['skill-version'] !== undefined && values['skill-version'] !== compatibility.cli) {
      throw new Error('The Agent Auth skill requires CLI ' + compatibility.skill + ' for this release. Install matching reviewed versions.');
    }
    const cli = await walletgate();
    const result = await cli.checkAgentRuntime(values.origin);
    return console.log(JSON.stringify({ status: 'success', version: pkg.version, ...result }));
  }
  if (command === 'setup') {
    const skillOnly = args[0] === 'skills';
    if (skillOnly) args.shift();
    const { values } = parseArgs({ args, options: {
      agent: { type: 'string' }, scope: { type: 'string' }, global: { type: 'boolean' },
      'install-cli': { type: 'boolean' }, tarball: { type: 'string' }, sha256: { type: 'string' },
    } });
    if (values.global && values.scope && values.scope !== 'user') throw new Error('Choose one installation scope.');
    values.scope = values.global ? 'user' : values.scope;
    values['install-cli'] = !skillOnly || values['install-cli'];
    if ((values.tarball || values.sha256) && !values['install-cli']) {
      throw new Error('Supply the reviewed tarball and digest to agent-auth setup.');
    }
    if (Boolean(values.tarball) !== Boolean(values.sha256)) {
      throw new Error('Supply --tarball and its reviewed --sha256 together.');
    }
    const result = await installSkill(root, values, pkg, compatibility);
    return console.log(JSON.stringify({ status: 'success', version: pkg.version, ...result }));
  }
  const cli = await walletgate();
  await cli.runAgentCommand([command, ...args]);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  // Node's argument-parser and filesystem errors can echo supplied values.
  const message = error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' ||
    error.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL' ? 'Invalid options. Run agent-auth help.' :
    (error instanceof Error && error.constructor === Error && !error.code || error?.constructor?.name === 'CliError')
      ? error.message : 'Agent Auth could not complete the command. Check installation and protected state permissions.';
  console.error(JSON.stringify({ status: 'terminal', error: message }));
  process.exitCode = 2;
}
