import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildName } from './yt-dlp.mjs';

test('the link downloader is the official build for the system it runs on', () => {
  assert.equal(buildName('darwin'), 'yt-dlp_macos');
  assert.equal(buildName('win32'), 'yt-dlp.exe');
  assert.equal(buildName('linux'), 'yt-dlp_linux');
});
