import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalSkill, stringify, verifyWalletGate } from './import-walletgate.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = join(root, 'vendor/walletgate');
const compatibility = JSON.parse(await readFile(join(root, 'compatibility.json')));
const pkg = JSON.parse(await readFile(join(root, 'package.json')));
const manifest = await verifyWalletGate(vendor, compatibility.walletgate.sourceCommit, compatibility.walletgate.manifestSha256);

if (pkg.private !== true || !/^\d+\.\d+\.\d+$/.test(compatibility.skillsInstaller) || Object.hasOwn(pkg, 'dependencies') || Object.hasOwn(pkg, 'optionalDependencies') ||
    !['release', 'cli', 'skill'].every(key => compatibility[key] === pkg.version) ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
  throw new Error('The independent package must use coordinated versions and its reviewed bundled dependencies.');
}
const approvedFiles = [
  'src/agent-auth.mjs', 'src/install-skill.mjs', 'src/release-source.mjs', 'skills/agent-auth/SKILL.md', 'skills/agent-auth/LICENSE',
  'skills/agent-auth/references/workflow.md', 'compatibility.json', 'vendor/walletgate/agent-cli.mjs',
  'vendor/walletgate/manifest.json', 'vendor/walletgate/third-party.txt', 'vendor/walletgate/LICENSE',
];
if (pkg.files.slice().sort().join(',') !== approvedFiles.sort().join(',') ||
    pkg.bin['agent-auth'] !== 'src/agent-auth.mjs') {
  throw new Error('Unexpected npm file allowlist or entry point.');
}

const expectedSkill = await canonicalSkill(vendor, pkg.version);
for (const [file, content] of Object.entries(expectedSkill)) {
  if (await readFile(join(root, 'skills/agent-auth', file), 'utf8') !== content) {
    throw new Error('Canonical Agent Auth skill drift: ' + file);
  }
}
if (!/^---\nname: agent-auth\ndescription: [^\n]{1,1024}\nlicense: MIT\nmetadata:\n  version: "[^"]+"\n---\n/.test(expectedSkill['SKILL.md']) ||
    !expectedSkill['SKILL.md'].includes('[the command reference](references/workflow.md)')) {
  throw new Error('Invalid or undiscoverable Agent Skills metadata.');
}

// The artifact could include example credential *field names*. Reject secret
// material rather than those schema properties and diagnostic messages.
const material = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\b(?:ghp_|github_pat_|npm_)[A-Za-z0-9_]{30,}\b|\b(?:sk-live-|sk-proj-)[A-Za-z0-9_-]{25,}\b|\b(?:secret|privateKey|access_token|client_secret)["']?\s*[:=]\s*["']0x[a-fA-F0-9]{64}["']/;
for (const file of [...approvedFiles, 'package.json', 'LICENSE', 'README.md', 'CHANGELOG.md']) {
  if (material.test(await readFile(join(root, file), 'utf8'))) throw new Error('Possible credential material in ' + file);
}
for (const dep of manifest.dependencies) {
  if (!dep.name || !dep.version || !dep.license || !dep.integrity?.startsWith('sha512-') ||
      new URL(dep.resolved).origin !== 'https://registry.npmjs.org') {
    throw new Error('Bundled dependency metadata or download source is invalid.');
  }
}
console.log('Verified pinned CLI, canonical skill, package inventory and credential scan.');

if (process.argv.includes('--audit')) {
  const directory = await mkdtemp(join(tmpdir(), 'agent-auth-audit-'));
  try {
    const audit = JSON.parse(await readFile(join(vendor, 'audit-lock.json')));
    const actual = Object.fromEntries(manifest.dependencies.map(dep => [dep.name, dep.version]));
    if (stringify(audit.packages[''].dependencies) !== stringify(actual)) throw new Error('Audit lock coverage mismatch.');
    await cp(join(vendor, 'audit-lock.json'), join(directory, 'package-lock.json'));
    await writeFile(join(directory, 'package.json'), stringify(audit.packages['']));
    execFileSync('npm', ['audit', '--package-lock-only', '--audit-level=high', '--registry=https://registry.npmjs.org'],
      { cwd: directory, stdio: 'inherit' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
