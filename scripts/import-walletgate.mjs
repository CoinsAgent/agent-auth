import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
export const artifactFiles = [
  'agent-cli.mjs', 'third-party.txt', 'LICENSE', 'audit-lock.json',
  'skill/SKILL.md', 'skill/references/workflow.md',
];
export const sha = content => createHash('sha256').update(content).digest('hex');
export const stringify = data => JSON.stringify(data, null, 2) + '\n';

export async function verifyWalletGate(directory, expectedCommit, expectedManifest) {
  const bytes = await readFile(resolve(directory, 'manifest.json'));
  const manifest = JSON.parse(bytes);
  if (!/^[a-f0-9]{40}$/.test(expectedCommit) || !/^[a-f0-9]{64}$/.test(expectedManifest) ||
      manifest.commit !== expectedCommit || sha(bytes) !== expectedManifest ||
      manifest.schema !== 1 || manifest.repository !== 'https://github.com/CoinsAgent/wallet-auth' ||
      !/^[a-f0-9]{40}$/.test(manifest.sourceTree) || manifest.license !== 'MIT' ||
      Object.keys(manifest.files).sort().join(',') !== artifactFiles.slice().sort().join(',')) {
    throw new Error('WalletGate manifest does not match the reviewed source and digest.');
  }
  for (const file of artifactFiles) {
    if (sha(await readFile(resolve(directory, file))) !== manifest.files[file]) {
      throw new Error('WalletGate artifact digest mismatch: ' + file);
    }
  }
  return manifest;
}

export async function canonicalSkill(directory, version) {
  const skill = await readFile(resolve(directory, 'skill/SKILL.md'), 'utf8');
  const workflow = await readFile(resolve(directory, 'skill/references/workflow.md'), 'utf8');
  const commandLine = 'Use `npm run --silent cli -- <command> --agent ...` from this repository.';
  if (!skill.includes(commandLine) || !workflow.includes('`npm run --silent cli --`')) {
    throw new Error('Review the changed upstream skill invocation before import.');
  }
  return {
    LICENSE: await readFile(resolve(directory, 'LICENSE'), 'utf8'),
    'SKILL.md': skill
      .replace('---\n\nUse', `license: MIT\nmetadata:\n  version: "${version}"\n---\n\nUse`)
      .replace(commandLine, `Use the \`agent-auth\` CLI. Run \`agent-auth doctor --skill-version ${version}\` before credential operations. If the command is missing or the versions differ, ask the operator to verify the tarball from https://github.com/CoinsAgent/agent-auth/releases/tag/v${version} and install it with \`npm install --global --ignore-scripts ./agent-auth-${version}.tgz\`, then run the check again.`),
    'references/workflow.md': workflow
      .replace(/^All examples use .*\.$/m, 'Use the matching installed Agent Auth CLI in a Linux runtime. The operator enables autonomous management on a freshly initialized development or test WalletGate deployment.')
      .replaceAll('npm run --silent cli --', 'agent-auth')
      .replaceAll(' --agent', '')
      .replace('from this repository', 'in the agent runtime'),
  };
}

async function importArtifact(directory, commit, digest) {
  await verifyWalletGate(directory, commit, digest);
  const compatibilityPath = resolve(root, 'compatibility.json');
  const compatibility = JSON.parse(await readFile(compatibilityPath));
  const canonical = await canonicalSkill(directory, compatibility.skill);
  const vendor = resolve(root, 'vendor/walletgate');
  for (const name of [...artifactFiles, 'manifest.json']) {
    const destination = resolve(vendor, name);
    await mkdir(dirname(destination), { recursive: true });
    await cp(resolve(directory, name), destination);
  }
  for (const [name, content] of Object.entries(canonical)) {
    const destination = resolve(root, 'skills/agent-auth', name);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
  compatibility.walletgate = { sourceCommit: commit, manifestSha256: digest };
  await writeFile(compatibilityPath, stringify(compatibility));
  console.log('Verified and imported WalletGate artifact ' + commit);
}

if (process.argv[1] && basename(process.argv[1]) === 'import-walletgate.mjs') {
  await importArtifact(process.argv[2], process.argv[3], process.argv[4]);
}
