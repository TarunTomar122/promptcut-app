import { launch, serve } from './host.mjs';

/**
 * Run local face landmark inference on numbered JPEG samples in a scratch folder: `run(faces, people)`, `faces(names)`
 * each one's face boxes, `people(names)` each one's person matte ({ w, h, data: base64 bytes, 0–255 }).
 */
export async function withFaceTracking(root, run, signal) {
  const site = await serve(root);
  let browser;
  const stop = () => { void browser?.close().catch(() => {}); };
  try {
    signal?.throwIfAborted();
    browser = await launch();
    signal?.throwIfAborted();
    signal?.addEventListener('abort', stop, { once: true });
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.request().url().startsWith(site.url + '/') ? route.continue() : route.abort());
    await page.route(site.url + '/tracking', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Face tracking</title>' }));
    await page.goto(site.url + '/tracking');
    return await run((files) => page.evaluate(async (names) => {
      const { faceLandmarks } = await import('/__film/vision-analyzer.mjs');
      const found = [];
      for (const name of names) {
        const response = await fetch('/' + name);
        if (!response.ok) throw new Error('Could not read the sampled frame.');
        const frame = await createImageBitmap(await response.blob());
        try {
          const faces = await faceLandmarks(frame);
          const boxes = faces.map((face) => {
            const xs = face.map(({ x }) => x), ys = face.map(({ y }) => y);
            return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
          });
          found.push(boxes);
        } finally { frame.close(); }
      }
      return found;
    }, files), (files) => page.evaluate(async (names) => {
      const { personMatte } = await import('/__film/vision-analyzer.mjs');
      const found = [];
      for (const name of names) {
        const response = await fetch('/' + name);
        if (!response.ok) throw new Error('Could not read the sampled frame.');
        const frame = await createImageBitmap(await response.blob());
        try {
          const { w, h, data } = await personMatte(frame);
          let text = '';
          for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
          found.push({ w, h, data: btoa(text) });
        } finally { frame.close(); }
      }
      return found;
    }, files));
  } finally {
    signal?.removeEventListener('abort', stop);
    await browser?.close().catch(() => {});
    await site.close();
  }
}
