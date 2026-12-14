import assert from 'node:assert/strict';
import { test } from 'node:test';
import { productPage, creativeLaunchRequest } from './launch-brief.ts';

test('a product link is enough, with no prescribed shot list, reference or duration', () => {
  const page = productPage('example.org/new');
  assert.equal(page, 'https://example.org/new');
  const request = creativeLaunchRequest(page, '', undefined, []);
  assert.match(request, /https:\/\/example.org\/new/);
  assert.doesNotMatch(request, /Horizon|reference-shots|My direction|My assets|seconds|tagline|Pulse/);
  assert.match(request, /You direct/);
});

test('inspiration stays distinct from available assets and user direction', () => {
  const request = creativeLaunchRequest(null, 'Quiet, widescreen.\nNo words.', 'assets/inspiration/example.mp4', ['assets/my demo.mp4']);
  assert.match(request, /inspiration only/);
  assert.match(request, /My assets: \["assets\/my demo.mp4"\]/);
  assert.ok(request.endsWith('Quiet, widescreen.\nNo words.'));
});

test('reject unsupported, private and credential-bearing product links', () => {
  for (const value of ['localhost', 'http://10.0.1.2', 'https://[::1]', 'http://2130706433',
    'file:///a.mp4','https://me:pw@example.org', 'javascript:alert(1)', 'an idea', 'https://example.org:1234']) {
    assert.equal(productPage(value), null, value);
  }
});
