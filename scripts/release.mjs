import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha, stringify } from './import-walletgate.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (command, args, options) => execFileSync(command, args, {
  cwd: root, encoding: 'utf8', ...options,
}).trim();
const pkg = JSON.parse(await readFile(join(root, 'package.json')));
const compatibility = JSON.parse(await readFile(join(root, 'compatibility.json')));
const upstream = JSON.parse(await readFile(join(root, 'vendor/walletgate/manifest.json')));
const manifestFile = 'release-manifest.json';
const packageFile = `coinsagent-agent-auth-${pkg.version}.tgz`;
const skillFile = `agent-auth-skill-${pkg.version}.tar.gz`;
const files = [packageFile, skillFile, 'sbom.cdx.json', 'compatibility.json', 'release-notes.md'];
const source = run('git', ['rev-parse', 'HEAD']);

function releaseReference(ref) {
  if (ref !== 'refs/tags/v' + pkg.version) throw new Error('The release ref must be the tag matching the package version.');
  if (run('git', ['rev-parse', ref + '^{commit}']) !== source) {
    throw new Error('Release tag does not identify the checked-out source revision.');
  }
}

async function prepare(directory, ref) {
  if (ref) releaseReference(ref);
  if (run('git', ['status', '--porcelain', '--untracked-files=all'])) {
    throw new Error('Use a clean, committed source tree to build a release candidate.');
  }
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length) throw new Error('Use an empty release output directory.');
  run('node', ['scripts/verify.mjs']);
  const pack = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', directory]))[0];
  if (pack.filename !== packageFile) throw new Error('Unexpected npm package filename.');
  const expected = [...pkg.files, 'LICENSE', 'README.md', 'package.json'].sort();
  if (pack.files.map(file => file.path).sort().join(',') !== expected.join(',')) {
    throw new Error('npm package contains unexpected or missing files.');
  }

  const timestamp = run('git', ['show', '-s', '--format=%ct', source]);
  const archive = execFileSync('tar', ['--sort=name', '--format=ustar', '--owner=0', '--group=0',
    '--numeric-owner', '--mtime=@' + timestamp, '--mode=u+rwX,go+rX,go-w', '-C', 'skills', '-cf', '-', 'agent-auth'],
  { cwd: root });
  await writeFile(join(directory, skillFile), execFileSync('gzip', ['-n'], { input: archive }));

  const components = upstream.dependencies.map(dep => ({
    type: 'library', name: dep.name, version: dep.version,
    purl: `pkg:npm/${dep.name.replace('@', '%40')}@${dep.version}`,
    licenses: [{ license: { id: dep.license } }],
    externalReferences: [{ type: 'distribution', url: dep.resolved }],
  }));
  await writeFile(join(directory, 'sbom.cdx.json'), stringify({
    bomFormat: 'CycloneDX', specVersion: '1.5', version: 1,
    metadata: { component: { type: 'application', name: pkg.name, version: pkg.version } },
    components,
  }));
  await writeFile(join(directory, 'compatibility.json'), stringify(compatibility));
  await writeFile(join(directory, 'release-notes.md'), await readFile(join(root, 'CHANGELOG.md')));

  const digests = {};
  for (const file of files) digests[file] = sha(await readFile(join(directory, file)));
  const manifest = stringify({
    schema: 1, repository: 'CoinsAgent/agent-auth', source, tag: 'v' + pkg.version,
    package: pkg.name, version: pkg.version, walletgateSource: upstream.commit,
    node: process.versions.node, npm: run('npm', ['--version']), files: digests,
  });
  await writeFile(join(directory, manifestFile), manifest);
  console.log(sha(manifest));
}

async function verify(directory, expectedDigest, ref) {
  releaseReference(ref);
  if (!/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error('Supply the reviewed SHA-256 manifest digest.');
  const content = await readFile(join(directory, manifestFile));
  const manifest = JSON.parse(content);
  const expectedFiles = [manifestFile, ...files].sort();
  if (sha(content) !== expectedDigest || manifest.schema !== 1 || manifest.repository !== 'CoinsAgent/agent-auth' ||
      manifest.source !== source || 'refs/tags/' + manifest.tag !== ref ||
      manifest.package !== pkg.name || manifest.version !== pkg.version ||
      manifest.walletgateSource !== upstream.commit ||
      Object.keys(manifest.files).sort().join(',') !== files.slice().sort().join(',') ||
      (await readdir(directory)).sort().join(',') !== expectedFiles.join(',')) {
    throw new Error('Release manifest, reference, or inventory differs from the reviewed candidate.');
  }
  for (const file of files) {
    if (sha(await readFile(join(directory, file))) !== manifest.files[file]) {
      throw new Error('Release artifact digest mismatch: ' + file);
    }
  }
}

if (process.argv[1] && basename(process.argv[1]) === 'release.mjs') {
  const [command, output = 'artifacts/release', digestOrRef, ref] = process.argv.slice(2);
  if (command === 'prepare') await prepare(resolve(output), digestOrRef);
  else if (command === 'verify') await verify(resolve(output), digestOrRef, ref);
  else throw new Error('Use release.mjs prepare or verify.');
}
