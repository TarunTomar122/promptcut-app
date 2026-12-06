import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { visionModel } from 'promptcut/kernel/vision-assets';
import { launch, serve } from './host.mjs';

/** Run the film's bundled vision tasks in an isolated, headless page with no network access beyond its own host. */
export async function stillVision({ person = false } = {}) {
  const names = ['face.task', ...(person ? ['person.tflite'] : [])];
  const models = new Map(await Promise.all(names.map(async (name) => [
    name, await visionModel(name, { download: false }),
  ])));
  const scratch = await mkdtemp(join(tmpdir(), 'promptcut-still-vision-'));
  let site, browser, closing;
  const close = () => (closing ??= (async () => {
    await browser?.close().catch(() => {});
    await site?.close();
    await rm(scratch, { force: true, recursive: true });
  })());
  try {
    site = await serve(scratch);
    browser = await launch();
    const page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url === site.url + '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Local Vision</title>' });
      if (!url.startsWith(site.url + '/__film/')) return route.abort();
      const model = url.split('/').at(-1);
      if (models.has(model)) return route.fulfill({ path: models.get(model) });
      return /\.(task|tflite|onnx)$/.test(model) ? route.abort() : route.continue();
    });
    await page.goto(site.url);
    return {
      close,
      async detect(file, { signal } = {}) {
        const time = AbortSignal.timeout(30_000);
        const deadline = signal ? AbortSignal.any([signal, time]) : time;
        const stop = () => { void close().catch(() => {}); };
        deadline.throwIfAborted();
        deadline.addEventListener('abort', stop, { once: true });
        try {
          const jpeg = (await readFile(file, { signal: deadline })).toString('base64');
          return await page.evaluate(async ({ jpeg, person }) => {
            const { frameSubjects } = await import('/__film/vision-analyzer.mjs');
            const image = new Image();
            image.src = 'data:image/jpeg;base64,' + jpeg;
            await image.decode();
            return frameSubjects(image, person);
          }, { jpeg, person });
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          if (time.aborted) throw new Error('Footage vision inference timed out.');
          throw error;
        } finally {
          deadline.removeEventListener('abort', stop);
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
