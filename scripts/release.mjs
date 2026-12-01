import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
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
const packageFile = `agent-auth-${pkg.version}.tgz`;
const skillFile = `agent-auth-skill-${pkg.version}.tar.gz`;
const files = [packageFile, skillFile, 'sbom.cdx.json', 'compatibility.json', 'release-notes.md'];
const checksumsFile = 'SHA256SUMS';
const releaseFiles = [manifestFile, checksumsFile, ...files].sort();
const repository = 'CoinsAgent/agent-auth';
const workflow = '.github/workflows/release.yml';
const source = run('git', ['rev-parse', 'HEAD']);

function releaseReference(ref) {
  if (ref !== 'refs/tags/v' + pkg.version) throw new Error('The release ref must be the tag matching the package version.');
  if (run('git', ['rev-parse', ref + '^{commit}']) !== source) {
    throw new Error('Release tag does not identify the checked-out source revision.');
  }
}

async function prepare(directory, ref) {
  if (ref && ref !== 'refs/heads/main') releaseReference(ref);
  if (run('git', ['status', '--porcelain', '--untracked-files=all'])) {
    throw new Error('Use a clean, committed source tree to build a release candidate.');
  }
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length) throw new Error('Use an empty release output directory.');
  run('node', ['scripts/verify.mjs']);
  const pack = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', directory]))[0];
  if (pack.filename !== 'coinsagent-agent-auth-' + pkg.version + '.tgz') throw new Error('Unexpected npm package filename.');
  const expected = [...pkg.files, 'LICENSE', 'README.md', 'package.json'].sort();
  if (pack.files.map(file => file.path).sort().join(',') !== expected.join(',')) {
    throw new Error('npm package contains unexpected or missing files.');
  }

  await rename(join(directory, pack.filename), join(directory, packageFile));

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
    schema: 1, repository, source, tag: 'v' + pkg.version,
    package: pkg.name, version: pkg.version, walletgateSource: upstream.commit,
    walletgateManifest: compatibility.walletgate.manifestSha256, skillsInstaller: compatibility.skillsInstaller,
    node: process.versions.node, npm: run('npm', ['--version']), files: digests,
  });
  await writeFile(join(directory, manifestFile), manifest);
  const checksumContents = checksums({ ...digests, [manifestFile]: sha(manifest) });
  await writeFile(join(directory, checksumsFile), checksumContents);
  console.log(sha(manifest));
}

function checksums(digests) {
  return Object.keys(digests).sort().map(name => digests[name] + '  ' + name + '\n').join('');
}

async function verify(directory, expectedDigest, ref, rehearsal = false) {
  if (!rehearsal || ref !== 'refs/heads/main') releaseReference(ref);
  if (!/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error('Supply the reviewed SHA-256 manifest digest.');
  const content = await readFile(join(directory, manifestFile));
  const manifest = JSON.parse(content);
  if (sha(content) !== expectedDigest || manifest.schema !== 1 || manifest.repository !== repository ||
      manifest.source !== source || manifest.tag !== 'v' + pkg.version ||
      manifest.package !== pkg.name || manifest.version !== pkg.version ||
      manifest.walletgateSource !== upstream.commit ||
      manifest.walletgateManifest !== compatibility.walletgate.manifestSha256 ||
      manifest.skillsInstaller !== compatibility.skillsInstaller ||
      Object.keys(manifest.files).sort().join(',') !== files.slice().sort().join(',') ||
      (await readdir(directory)).sort().join(',') !== releaseFiles.join(',')) {
    throw new Error('Release manifest, reference, or inventory differs from the reviewed candidate.');
  }
  for (const file of files) {
    if (sha(await readFile(join(directory, file))) !== manifest.files[file]) {
      throw new Error('Release artifact digest mismatch: ' + file);
    }
  }
  const checksumContents = await readFile(join(directory, checksumsFile), 'utf8');
  if (checksumContents !== checksums({ ...manifest.files, [manifestFile]: expectedDigest })) {
    throw new Error('Release checksum inventory differs from the reviewed candidate.');
  }
  return manifest;
}

const github = args => run('gh', args);
const api = (path, request = github, args = []) => JSON.parse(request(['api', path, ...args]));
const endpoint = 'repos/' + repository + '/';

export function requireReleaseProtection(environment) {
  const reviewer = environment.protection_rules?.some(rule => rule.type === 'required_reviewers' &&
    rule.reviewers?.some(entry => entry.type === 'User' && entry.reviewer?.type === 'User'));
  if (environment.name !== 'release' || environment.can_admins_bypass !== false || !reviewer) {
    throw new Error('A protected release environment with a human reviewer and no administrator bypass is required.');
  }
}

export function requireReleaseApproval(reviews, environment, attempt) {
  requireReleaseProtection(environment);
  const reviewerIds = environment.protection_rules.filter(rule => rule.type === 'required_reviewers')
    .flatMap(rule => rule.reviewers ?? [])
    .filter(entry => entry.type === 'User' && entry.reviewer?.type === 'User')
    .map(entry => entry.reviewer.id);
  const decisions = reviews.filter(review => review.environments?.some(target => target.id === environment.id &&
    target.name === 'release'));
  if (attempt !== '1' || decisions.some(review => review.state === 'rejected' || review.state === 'cancelled') ||
      !decisions.some(review => review.state === 'approved' && review.user?.type === 'User' &&
        reviewerIds.includes(review.user.id))) {
    throw new Error('GitHub must record human approval of the current release environment on a fresh run.');
  }
}

function requireHost() {
  if (process.env.GITHUB_REPOSITORY !== repository || process.env.GITHUB_WORKFLOW_REF?.split('@')[0] !== repository + '/' + workflow ||
      process.env.GITHUB_SHA !== source) throw new Error('This operation requires the reviewed GitHub release workflow and source.');
}

function validateRun(runId) {
  requireHost();
  if (!/^[1-9][0-9]*$/.test(runId)) throw new Error('Supply the reviewed preparation run ID.');
  const runEndpoint = endpoint + 'actions/runs/' + runId;
  const candidate = api(runEndpoint);
  if (candidate.event !== 'workflow_dispatch' || candidate.conclusion !== 'success' ||
      candidate.path?.split('@')[0] !== workflow || candidate.head_sha !== source ||
      candidate.repository?.full_name !== repository) {
    throw new Error('The preparation run did not succeed for this source and workflow.');
  }
  const jobs = api(runEndpoint + '/jobs?filter=latest');
  if (!jobs.jobs?.some(job => job.name === 'prepare' && job.conclusion === 'success')) {
    throw new Error('The reviewed run did not prepare release assets.');
  }
  requireReleaseProtection(api(endpoint + 'environments/release'));
}

function requireHostApproval() {
  requireHost();
  if (!/^[1-9][0-9]*$/.test(process.env.GITHUB_RUN_ID)) throw new Error('The GitHub run number is required.');
  const environment = api(endpoint + 'environments/release');
  const reviews = api(endpoint + 'actions/runs/' + process.env.GITHUB_RUN_ID + '/approvals');
  requireReleaseApproval(reviews, environment, process.env.GITHUB_RUN_ATTEMPT);
}

function verifyAttestations(directory) {
  for (const file of releaseFiles) {
    github(['attestation', 'verify', join(directory, file), '--repo', repository,
      '--source-digest', source, '--signer-workflow', repository + '/' + workflow]);
  }
}

export async function publishDraft(directory, manifest, request = github) {
  const tag = manifest.tag;
  if (api(endpoint + 'commits/' + tag, request).sha !== manifest.source) {
    throw new Error('The GitHub tag does not identify the reviewed source.');
  }
  const listed = JSON.parse(request(['api', '--paginate', '--slurp', endpoint + 'releases?per_page=100']));
  const existing = listed.flat().filter(release => release.tag_name === tag);
  if (existing.length > 1 || existing.some(release => !release.draft)) {
    throw new Error('The selected version already exists as a published or conflicting release.');
  }
  let draft = existing[0];
  if (!draft) {
    request(['release', 'create', tag, '--draft', '--verify-tag', '--repo', repository,
      '--notes-file', join(directory, 'release-notes.md')]);
    const releases = JSON.parse(request(['api', '--paginate', '--slurp', endpoint + 'releases?per_page=100']));
    draft = releases.flat().find(release => release.tag_name === tag && release.draft);
  }
  if (!draft?.id) throw new Error('The GitHub draft release could not be verified.');
  const expected = Object.fromEntries(await Promise.all(releaseFiles.map(async name =>
    [name, 'sha256:' + sha(await readFile(join(directory, name)))])));
  const releaseEndpoint = endpoint + 'releases/' + draft.id;
  function assets(release) {
    if (release.draft !== true || release.tag_name !== tag || !Array.isArray(release.assets)) {
      throw new Error('The release draft identity changed.');
    }
    const names = new Set();
    for (const asset of release.assets) {
      if (names.has(asset.name) || !Object.hasOwn(expected, asset.name) ||
          asset.state !== 'uploaded' || asset.digest !== expected[asset.name]) {
        throw new Error('A draft asset differs from the reviewed inventory. Its bytes were preserved.');
      }
      names.add(asset.name);
    }
    return names;
  }

  try {
    const before = assets(api(releaseEndpoint, request));
    for (const file of releaseFiles) {
      if (!before.has(file)) request(['release', 'upload', tag, join(directory, file), '--repo', repository]);
    }
    if (assets(api(releaseEndpoint, request)).size !== releaseFiles.length ||
        api(endpoint + 'commits/' + tag, request).sha !== manifest.source) {
      throw new Error('The draft asset set or GitHub tag is incomplete or inconsistent.');
    }
    const result = api(releaseEndpoint, request, ['--method', 'PATCH', '-F', 'draft=false']);
    if (result.draft !== false || result.tag_name !== tag || result.immutable !== true) {
      throw new Error('GitHub did not confirm immutable publication.');
    }
  } catch (error) {
    throw new Error('GitHub release could not be confirmed. Inspect the draft and preserve reviewed assets. ' +
      (error.code ? 'A GitHub request failed.' : error.message), { cause: error });
  }
}

if (process.argv[1] && basename(process.argv[1]) === 'release.mjs') {
  const [command, output = 'artifacts/release', digestOrRef, ref] = process.argv.slice(2);
  if (command === 'prepare') await prepare(resolve(output), digestOrRef);
  else if (command === 'verify') await verify(resolve(output), digestOrRef, ref);
  else if (command === 'validate-run') validateRun(output);
  else if (command === 'review') requireHostApproval();
  else if (command === 'rehearse' || command === 'publish') {
    requireHostApproval();
    const rehearsal = command === 'rehearse';
    const directory = resolve(output);
    const manifest = await verify(directory, digestOrRef, ref, rehearsal);
    verifyAttestations(directory);
    if (rehearsal) console.log('Verified exact approved artifacts in the GitHub rehearsal.');
    else await publishDraft(directory, manifest);
  } else throw new Error('Use a documented release preparation, verification or GitHub workflow command.');
}
