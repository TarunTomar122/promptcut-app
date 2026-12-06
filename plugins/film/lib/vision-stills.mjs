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
  let site, browser;
  const close = async () => {
    await browser?.close().catch(() => {});
    await site?.close();
    await rm(scratch, { force: true, recursive: true });
  };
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
      async detect(file) {
        const jpeg = (await readFile(file)).toString('base64');
        return page.evaluate(async ({ jpeg, person }) => {
          const { frameSubjects } = await import('/__film/vision-analyzer.mjs');
          const image = new Image();
          image.src = 'data:image/jpeg;base64,' + jpeg;
          await image.decode();
          return frameSubjects(image, person);
        }, { jpeg, person });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
