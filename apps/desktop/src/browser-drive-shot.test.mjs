// A tab's screenshot when the window has no picture of it to give ("Current display surface not available for
// capture"): the page draws it through the DevTools protocol, the same size and scale as the window's would be.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driverOf } from './browser-drive.mjs';

function tab({ surface }) {
  const sent = [];
  const contents = {
    isDestroyed: () => false,
    capturePage: async () => { if (!surface) throw new Error('Current display surface not available for capture'); return { isEmpty: () => false, getSize: () => ({ width: 2880, height: 1800 }), resize: ({ width, height }) => ({ toJPEG: () => Buffer.from(`window ${width}x${height}`) }), toPNG: () => Buffer.from('window png') }; },
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => (code.includes('.view(') ? { width: 1440, height: 900 } : code.includes('.captureRect(') ? { x: 10, y: 20, width: 300, height: 200 } : null),
    debugger: {
      attached: false,
      isAttached() { return this.attached; },
      attach() { this.attached = true; },
      detach() { this.attached = false; },
      async sendCommand(method, params) {
        sent.push([method, params]);
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 1500 } };
        if (method === 'Runtime.evaluate') return { result: { value: 2 } };
        if (method === 'Page.captureScreenshot') return { data: Buffer.from(`drawn ${params.format}`).toString('base64') };
        return {};
      },
    },
  };
  return { driver: driverOf(contents), sent };
}

test('a screenshot is drawn by the page when the window has none to give', async () => {
  const { driver, sent } = tab({ surface: false });
  const shot = await driver.screenshot({ hidden: false });
  assert.equal(Buffer.from(shot.data, 'base64').toString(), 'drawn jpeg');
  assert.deepEqual([shot.width, shot.height], [1280, 800]);
  assert.ok(Math.abs(shot.scale - 1440 / 1280) < 1e-9);
  const [, params] = sent.find(([m]) => m === 'Page.captureScreenshot');
  assert.deepEqual(params.clip, { x: 0, y: 1500, width: 1440, height: 900, scale: 1280 / 1440 });
});

test('a part of the page is drawn at the screen\'s sharpness when the window has none to give', async () => {
  const { driver, sent } = tab({ surface: false });
  const png = await driver.capture({ hidden: false, selector: '.card' });
  assert.equal(png.toString(), 'drawn png');
  const [, params] = sent.find(([m]) => m === 'Page.captureScreenshot');
  assert.deepEqual(params.clip, { x: 10, y: 1520, width: 300, height: 200, scale: 2 });
});

test('the window\'s own picture is used when it has one', async () => {
  const { driver, sent } = tab({ surface: true });
  const shot = await driver.screenshot({ hidden: false });
  assert.equal(Buffer.from(shot.data, 'base64').toString(), 'window 1280x800');
  assert.equal(sent.some(([m]) => m === 'Page.captureScreenshot'), false);
});
