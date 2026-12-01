import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';

const repository = 'CoinsAgent/agent-auth';
const api = 'https://api.github.com/repos/' + repository + '/';
const releaseHost = 'https://github.com/' + repository + '/releases/download/';
const assetHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const maxTarball = 8 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isCommit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

async function bytes(url, request, maximum, asset = false) {
  let target = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    if (target.protocol !== 'https:' || target.username || target.password ||
        target.port || (asset ? !assetHosts.has(target.hostname) : target.hostname !== 'api.github.com')) {
      throw new Error('Release download redirected away from an approved GitHub host.');
    }
    const response = await request(target.href, {
      credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(15_000),
      headers: asset ? {} : { accept: 'application/vnd.github+json' },
    });
    if (asset && [301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) break;
      target = new URL(location, target);
      continue;
    }
    if (!response.ok || !response.body) throw new Error('The selected reviewed GitHub release asset is unavailable.');
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > maximum) {
        void reader.cancel().catch(() => {});
        throw new Error('The selected release asset exceeds the supported size.');
      }
      chunks.push(value);
    }
  }
  throw new Error('GitHub release redirected too many times.');
}

export async function verifiedGitHubTarball(version, walletgateSource, request = fetch) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || !isCommit(walletgateSource)) {
    throw new Error('The package has invalid release metadata.');
  }
  const tag = 'v' + version;
  const filename = 'agent-auth-' + version + '.tgz';
  const release = JSON.parse(await bytes(api + 'releases/tags/' + tag, request, 128 * 1024));
  if (release.tag_name !== tag || release.draft !== false || release.immutable !== true || !release.published_at ||
      !Array.isArray(release.assets)) {
    throw new Error('Select an immutable GitHub release or supply a verified local tarball and SHA-256.');
  }
  function asset(name) {
    const matches = release.assets.filter(item => item?.name === name);
    const url = releaseHost + tag + '/' + name;
    const saved = matches[0];
    if (matches.length !== 1 || saved.browser_download_url !== url || saved.state !== 'uploaded' ||
        !saved.digest?.startsWith('sha256:') || !isDigest(saved.digest.slice(7))) {
      throw new Error('The selected GitHub release is missing a verified asset.');
    }
    return { url, digest: saved.digest.slice(7) };
  }
  const manifestAsset = asset('release-manifest.json');
  const tarball = asset(filename);
  const manifestBytes = await bytes(manifestAsset.url, request, 64 * 1024, true);
  if (sha256(manifestBytes) !== manifestAsset.digest) throw new Error('Release manifest digest mismatch.');
  const manifest = JSON.parse(manifestBytes);
  const commit = JSON.parse(await bytes(api + 'commits/' + tag, request, 512 * 1024));
  if (manifest.schema !== 1 || manifest.repository !== repository || manifest.version !== version ||
      manifest.tag !== tag || manifest.package !== '@coinsagent/agent-auth' ||
      !isCommit(manifest.source) || manifest.source !== commit.sha ||
      manifest.walletgateSource !== walletgateSource || manifest.files?.[filename] !== tarball.digest) {
    throw new Error('The reviewed release tag, sources or asset digest do not match.');
  }
  const content = await bytes(tarball.url, request, maxTarball, true);
  if (sha256(content) !== tarball.digest) throw new Error('CLI tarball digest mismatch.');
  return content;
}

export async function verifiedLocalTarball(path, digest) {
  if (!path || !isDigest(digest)) throw new Error('Supply --tarball and its reviewed --sha256 together.');
  const file = await stat(path);
  if (!file.isFile() || file.size > maxTarball) throw new Error('Supply a regular CLI tarball within the supported size.');
  const content = await readFile(path);
  if (content.length > maxTarball || sha256(content) !== digest) throw new Error('CLI tarball digest mismatch.');
  return content;
}
