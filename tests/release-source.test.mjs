import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { verifiedGitHubTarball, verifiedLocalTarball } from '../src/release-source.mjs';
import { publishDraft, requireReleaseApproval, requireReleaseProtection } from '../scripts/release.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const releaseBase = 'https://github.com/CoinsAgent/agent-auth/releases/download/v0.1.0/';
const api = 'https://api.github.com/repos/CoinsAgent/agent-auth/';
const upstream = 'a'.repeat(40);
const source = 'b'.repeat(40);
const tarball = Buffer.from('synthetic verified zip bytes');

function releaseFixture(options = {}) {
  const filename = 'agent-auth-0.1.0.tgz';
  const manifest = JSON.stringify({
    schema: 1, repository: 'CoinsAgent/agent-auth', version: '0.1.0', tag: 'v0.1.0',
    package: '@coinsagent/agent-auth', source, walletgateSource: upstream,
    files: { [filename]: sha(tarball) },
  });
  const meta = (name, digest) => ({ name, state: 'uploaded',
    browser_download_url: releaseBase + name, digest: 'sha256:' + digest });
  const release = { tag_name: 'v0.1.0', immutable: true, draft: false, published_at: '2026-12-01T00:00:00Z',
    assets: [meta(filename, sha(tarball)), meta('release-manifest.json', sha(manifest))] };
  Object.assign(release, options.release);
  const calls = [];
  async function request(url, init) {
    calls.push(url);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
    assert.ok(!Object.hasOwn(init.headers, 'authorization'));
    if (url === api + 'releases/tags/v0.1.0') return Response.json(release);
    if (url === api + 'commits/v0.1.0') return Response.json({ sha: options.commit ?? source });
    if (url === releaseBase + 'release-manifest.json') return new Response(options.manifest ?? manifest);
    if (url === releaseBase + filename) {
      if (options.redirect) return Response.redirect(options.redirect);
      return new Response(options.tarball ?? tarball);
    }
    if (url === 'https://release-assets.githubusercontent.com/fixture') return new Response(tarball);
    throw new Error('Unexpected request: ' + url);
  }
  return { calls, request };
}

test('selects the exact immutable GitHub release asset and verifies the commit and bytes', async () => {
  const fixture = releaseFixture({ redirect: 'https://release-assets.githubusercontent.com/fixture' });
  assert.deepEqual(await verifiedGitHubTarball('0.1.0', upstream, fixture.request), tarball);
  assert.deepEqual(fixture.calls, [
    api + 'releases/tags/v0.1.0', releaseBase + 'release-manifest.json', api + 'commits/v0.1.0',
    releaseBase + 'agent-auth-0.1.0.tgz', 'https://release-assets.githubusercontent.com/fixture',
  ]);
});

test('rejects mutable releases, replaced bytes, wrong source and foreign redirects', async () => {
  const fixtures = [
    [{ release: { immutable: false } }, /immutable GitHub release/],
    [{ release: { draft: true } }, /immutable GitHub release/],
    [{ release: { assets: [] } }, /missing a verified asset/],
    [{ manifest: 'another manifest' }, /manifest digest mismatch/],
    [{ commit: 'c'.repeat(40) }, /tag, sources or asset digest/],
    [{ tarball: 'another cli' }, /tarball digest mismatch/],
    [{ redirect: 'https://elsewhere.invalid/asset' }, /approved GitHub host/],
  ];
  for (const [options, error] of fixtures) {
    const fixture = releaseFixture(options);
    await assert.rejects(verifiedGitHubTarball('0.1.0', upstream, fixture.request), error);
    assert.ok(fixture.calls.every(url => !url.includes('elsewhere.invalid')));
  }
});

test('checks a reviewed local tarball against its supplied SHA-256', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-auth-digest-test-'));
  const path = join(directory, 'agent-auth-0.1.0.tgz');
  try {
    await writeFile(path, tarball);
    assert.deepEqual(await verifiedLocalTarball(path, sha(tarball)), tarball);
    await assert.rejects(verifiedLocalTarball(path, sha('replaced')), /tarball digest mismatch/);
    await assert.rejects(verifiedLocalTarball(path), /reviewed --sha256/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('controlled approval model accepts the reviewed environment and rejects other run states', () => {
  const environment = { id: 77, name: 'release', can_admins_bypass: false,
    protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { type: 'User', id: 50 } }] }] };
  const approved = { state: 'approved', user: { type: 'User', id: 50 }, environments: [{ id: 77, name: 'release' }] };
  assert.doesNotThrow(() => requireReleaseProtection(environment));
  assert.doesNotThrow(() => requireReleaseApproval([approved], environment, '1'));
  for (const history of [
    [],
    [{ ...approved, state: 'rejected' }],
    [{ ...approved, state: 'cancelled' }],
    [{ ...approved, user: { type: 'Bot' } }],
    [{ ...approved, user: { type: 'User', id: 99 } }],
    [{ ...approved, environments: [{ id: 80, name: 'release' }] }],
  ]) assert.throws(() => requireReleaseApproval(history, environment, '1'), /record human approval/);
  assert.throws(() => requireReleaseApproval([approved], environment, '2'), /fresh run/);
  assert.throws(() => requireReleaseProtection({ ...environment, can_admins_bypass: true }), /administrator bypass/);
});

test('controlled draft publication handles upload failure, resumes exact bytes and refuses replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-auth-release-draft-'));
  const files = ['SHA256SUMS', 'release-manifest.json', 'agent-auth-0.1.0.tgz',
    'agent-auth-skill-0.1.0.tar.gz', 'sbom.cdx.json', 'compatibility.json', 'release-notes.md'];
  const draft = { id: 88, tag_name: 'v0.1.0', draft: true, assets: [] };
  let fail = true;
  let tagSha = source;
  let created = false;
  let patches = 0;
  const uploads = [];
  function request(args) {
    if (args[0] === 'release' && args[1] === 'create') {
      assert.ok(args.includes('--draft') && args.includes('--verify-tag'));
      created = true;
      return '';
    }
    if (args[0] === 'release' && args[1] === 'upload') {
      assert.ok(!args.includes('--clobber'));
      const name = basename(args[3]);
      if (fail && uploads.length === 1) throw new Error('fixture network failure');
      uploads.push(name);
      draft.assets.push({ name, state: 'uploaded', digest: 'sha256:' + sha(name) });
      return '';
    }
    if (args.includes('repos/CoinsAgent/agent-auth/releases?per_page=100')) {
      return JSON.stringify([created ? [draft] : []]);
    }
    if (args[1] === 'repos/CoinsAgent/agent-auth/commits/v0.1.0') return JSON.stringify({ sha: tagSha });
    if (args.includes('PATCH')) {
      patches++;
      draft.draft = false;
      draft.immutable = true;
    }
    if (args[1] === 'repos/CoinsAgent/agent-auth/releases/88') return JSON.stringify(draft);
    throw new Error('Unexpected fixture request.');
  }
  const publish = () => publishDraft(directory, { tag: 'v0.1.0', source }, request);
  try {
    await Promise.all(files.map(file => writeFile(join(directory, file), file)));
    await assert.rejects(publish(), /Inspect the draft/);
    assert.equal(draft.draft, true);
    assert.equal(patches, 0);
    fail = false;
    const original = draft.assets[0].digest;
    draft.assets[0].digest = 'sha256:' + sha('substituted');
    await assert.rejects(publish(), /differs from the reviewed inventory/);
    draft.assets[0].digest = original;
    tagSha = 'c'.repeat(40);
    await assert.rejects(publish(), /tag does not identify the reviewed source/);
    assert.equal(patches, 0);
    tagSha = source;
    await publish();
    assert.equal(draft.draft, false);
    assert.equal(patches, 1);
    assert.deepEqual(uploads.slice().sort(), files.slice().sort());
    await assert.rejects(publish(), /already exists as a published/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
