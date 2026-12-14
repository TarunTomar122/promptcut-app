import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SourceError, createSpeedMeter, fetchErrorKey, followFetch, formatBytes, formatSeconds, looksLikeRepoUrl,
  pathCrumbs, secondsLeft, seenSkills, sourcesApi, type FetchJob,
  SKILLS_CHANGED, watchSkills, seenCatalog, type SkillEntry,
} from './project-sources.ts';

test('older skills responses cannot erase a refreshed catalog or overwrite its newer list', async (t) => {
  const pending: Array<(r: Response) => void> = [];
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>((resolve) => pending.push(resolve)));
  const old = sourcesApi.skills('catalog-race'), latest = sourcesApi.skills('catalog-race');
  const skill = { uid: 'promptcut/available', name: 'available', description: '', source: 'official', scripts: 0 };
  pending[1](new Response(JSON.stringify({ skills: [skill], catalog: { read: '2026-11-08T12:00:00Z' } })));
  await latest;
  pending[0](new Response(JSON.stringify({ skills: [], catalog: null })));
  await old;
  assert.deepEqual(seenSkills('catalog-race'), [skill]);
  assert.equal(seenCatalog(), '2026-11-08T12:00:00Z');
});

test('a skills response that breaks after its headers keeps the last list and reports a failed refresh', async (t) => {
  const skill = { uid: 'promptcut/cached', name: 'cached', description: '', source: 'official', scripts: 0 };
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ skills: [skill] })));
  await sourcesApi.skills('broken-body');
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { controller.error(new DOMException('The response body stalled.', 'TimeoutError')); },
  })));
  assert.deepEqual(await sourcesApi.skills('broken-body'), [skill]);
  assert.deepEqual(seenSkills('broken-body'), [skill]);
  await assert.rejects(sourcesApi.readDiscover(), /body stalled/);
});

test('cover edits update cached personal skills, preserve project overrides, and retain state on failure', async (t) => {
  const mine = { uid: 'local/cover-edit', name: 'cover-edit', description: '', source: 'mine', scripts: 0, cover: '/old.png' };
  const project = { ...mine, uid: 'project/cover-edit', source: 'project' };
  const requests: Array<{ path: string; method: string; body?: string }> = [];
  t.mock.method(globalThis, 'fetch', async (path: string, opts: RequestInit = {}) => {
    requests.push({ path, method: String(opts.method ?? 'GET'), body: opts.body as string | undefined });
    if (opts.method === 'PUT') return new Response(JSON.stringify({ cover: '/new.png' }));
    if (opts.method === 'DELETE') return new Response(JSON.stringify({ cover: null }));
    return new Response(JSON.stringify({ skills: path.includes('override') ? [project] : [mine] }));
  });
  await sourcesApi.skills('personal');
  await sourcesApi.skills('override');
  assert.equal(await sourcesApi.setSkillCover(mine.uid, 'data:image/png;base64,test', 'personal'), '/new.png');
  assert.deepEqual(requests.at(-1), { path: '/api/skills/local%2Fcover-edit/cover?project=personal', method: 'PUT', body: '{"cover":"data:image/png;base64,test"}' });
  assert.equal(seenSkills('personal')?.[0]?.cover, '/new.png');
  assert.equal(seenSkills('override')?.[0]?.cover, '/old.png');
  t.mock.method(globalThis, 'fetch', async () => new Response('{"error":"not saved"}', { status: 400 }));
  await assert.rejects(sourcesApi.setSkillCover(mine.uid, null, 'personal'), /not saved/);
  assert.equal(seenSkills('personal')?.[0]?.cover, '/new.png');
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (_path: string, opts: RequestInit) => {
    assert.equal(opts.method, 'DELETE');
    assert.equal(opts.body, undefined);
    return new Response('{"cover":null}');
  });
  assert.equal(await sourcesApi.setSkillCover(mine.uid, null, 'personal'), null);
  assert.equal(seenSkills('personal')?.[0]?.cover, undefined);
});

test('an open skills gallery reloads the current project after an addition and stops when closed', async (t) => {
  const events = new EventTarget();
  const lists: SkillEntry[][] = [];
  const paths: string[] = [];
  let skills: SkillEntry[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    paths.push(path);
    return new Response(JSON.stringify({ skills }));
  });
  const stop = watchSkills('film 1', (list) => lists.push(list), events);
  await new Promise(setImmediate);
  assert.deepEqual(lists, [[]]);
  skills = [{ name: 'new-skill', description: 'Added', source: 'mine', scripts: 0 }];
  events.dispatchEvent(new Event(SKILLS_CHANGED));
  await new Promise(setImmediate);
  assert.deepEqual(lists.at(-1), skills);
  assert.deepEqual(paths, ['/api/skills?project=film%201', '/api/skills?project=film%201']);
  stop();
  events.dispatchEvent(new Event(SKILLS_CHANGED));
  await new Promise(setImmediate);
  assert.equal(paths.length, 2);
});

test('a pre-addition request or closed gallery cannot publish a stale list', async (t) => {
  const events = new EventTarget();
  const pending: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>((resolve) => pending.push(resolve)));
  const lists: SkillEntry[][] = [];
  const stop = watchSkills(null, (list) => lists.push(list), events);
  events.dispatchEvent(new Event(SKILLS_CHANGED));
  const added: SkillEntry[] = [{ name: 'added', description: '', source: 'mine', scripts: 0 }];
  pending[1]!(new Response(JSON.stringify({ skills: added })));
  await new Promise(setImmediate);
  pending[0]!(new Response(JSON.stringify({ skills: [] })));
  await new Promise(setImmediate);
  assert.deepEqual(lists, [added]);
  events.dispatchEvent(new Event(SKILLS_CHANGED));
  stop();
  pending[2]!(new Response(JSON.stringify({ skills: [] })));
  await new Promise(setImmediate);
  assert.deepEqual(lists, [added]);
});

test('what looks like a repository address enables "Get"', () => {
  assert.ok(looksLikeRepoUrl('https://github.com/promptcut/examples/tree/main/one-prompt'));
  assert.ok(looksLikeRepoUrl('  github.com/promptcut/examples '));
  assert.ok(looksLikeRepoUrl('https://gitlab.com/group/film'));
  assert.ok(!looksLikeRepoUrl('https://github.com/promptcut'));
  assert.ok(!looksLikeRepoUrl('https://example.com/a/b'));
  assert.ok(!looksLikeRepoUrl(''));
});

test('sizes and lengths as people read them', () => {
  assert.equal(formatBytes(0), '0 KB');
  assert.equal(formatBytes(51_452), '50 KB');
  assert.equal(formatBytes(12.4 * 1024 * 1024), '12.4 MB');
  assert.equal(formatBytes(1.25 * 1024 ** 3), '1.3 GB');
  assert.equal(formatSeconds(89), '1:29');
  assert.equal(formatSeconds(5.6), '0:06');
});

test('a download\'s speed is what came over the last few seconds; the time left follows from it', () => {
  const speed = createSpeedMeter(5000);
  assert.equal(speed(0, 0), null, 'nothing to go on yet');
  assert.equal(speed(500_000, 500), null, 'under a second');
  assert.equal(speed(1_000_000, 1000), 1_000_000);
  for (let s = 2; s <= 10; s++) speed(1_000_000 * s, s * 1000);
  /* it stalls: within the window the speed falls, it does not keep the old average */
  assert.equal(speed(10_000_000, 14_000), 1_000_000 * 1 / 5);
  assert.equal(speed(10_000_000, 16_000), 0);
  /* fewer bytes: another download, measured afresh */
  assert.equal(speed(0, 17_000), null);
  assert.equal(secondsLeft(2_000_000, 10_000_000, 1_000_000), 8);
  assert.equal(secondsLeft(2_000_000, null, 1_000_000), null, 'no total');
  assert.equal(secondsLeft(2_000_000, 10_000_000, 0), null, 'nothing coming');
});

test('breadcrumbs from the home folder, on macOS, Linux and Windows paths', () => {
  assert.deepEqual(pathCrumbs('/Volumes/work/Movies/Films', '/Volumes/work'), [
    { name: '~', path: '/Volumes/work' }, { name: 'Movies', path: '/Volumes/work/Movies' }, { name: 'Films', path: '/Volumes/work/Movies/Films' },
  ]);
  assert.deepEqual(pathCrumbs('/srv/me', '/srv/me', 'me'), [{ name: 'me', path: '/srv/me' }]);
  assert.deepEqual(pathCrumbs('D:\\work\\Videos', 'D:\\work').map((c) => c.path), ['D:\\work', 'D:\\work\\Videos']);
  /* a folder beside the root that starts with its name is not in it */
  assert.deepEqual(pathCrumbs('/Volumes/work/Films-old/x', '/Volumes/work/Films'), [{ name: '/Volumes/work/Films-old/x', path: '/Volumes/work/Films-old/x' }]);
});

test('each failure code has its own words; others say the server\'s message', () => {
  assert.equal(fetchErrorKey('not-a-project'), 'projects.fetch.error.notAProject');
  assert.equal(fetchErrorKey('access'), 'projects.fetch.error.access');
  assert.equal(fetchErrorKey('too-big'), 'projects.fetch.error.tooBig');
  assert.equal(fetchErrorKey('failed'), null);
  assert.equal(fetchErrorKey(undefined), null);
});

const job = (over: Partial<FetchJob> = {}): FetchJob => ({ id: 'j', url: 'u', label: 'o/r', state: 'running', phase: 'lookup', percent: null, bytes: 0, total: null, ...over });
const now = () => Promise.resolve();

test('a fetch is followed until it is done, each state told', async () => {
  const answers = [job({ phase: 'download', bytes: 10 }), job({ phase: 'copy', bytes: 20 }), job({ state: 'done', project: { id: 'p' } })];
  const seen: string[] = [];
  const { done } = followFetch(job(), (j) => seen.push(`${j.state}:${j.phase}`), { get: async () => answers.shift()!, wait: now });
  assert.equal((await done)?.project?.id, 'p');
  assert.deepEqual(seen, ['running:lookup', 'running:download', 'running:copy', 'done:lookup']);
});

test('a job Studio no longer knows has ended; a few missed answers are waited out', async () => {
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls < 3) throw new Error('down'); return job({ state: 'failed', code: 'not-a-project' }); };
  assert.equal((await followFetch(job(), () => {}, { get: flaky, wait: now }).done)?.code, 'not-a-project');
  const gone = async (): Promise<FetchJob> => { throw new SourceError('No such fetch.', 404, 'none'); };
  assert.equal((await followFetch(job(), () => {}, { get: gone, wait: now }).done)?.code, 'lost');
});

test('stopped, it tells nothing more', async () => {
  const seen: FetchJob[] = [];
  const follow = followFetch(job(), (j) => seen.push(j), { get: async () => job({ state: 'done' }), wait: now });
  follow.stop();
  assert.equal(await follow.done, null);
  assert.equal(seen.length, 1);
});

test('a length past an hour keeps its hours, as the timeline names it', () => {
  assert.equal(formatSeconds(3723), '1:02:03');
  assert.equal(formatSeconds(89), '1:29');
});

test('simultaneous project panels share the initial skill list, while edits and other projects read independently', async (t) => {
  const pending: Array<(r: Response) => void> = [];
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>((resolve) => pending.push(resolve)));
  const first = sourcesApi.initialSkills('panel');
  assert.equal(sourcesApi.initialSkills('panel'), first);
  const other = sourcesApi.initialSkills('other-panel');
  const refreshed = sourcesApi.skills('panel');
  assert.equal(sourcesApi.initialSkills('panel'), refreshed);
  assert.equal(pending.length, 3);
  pending[2]!(new Response('{"skills":[{"uid":"new"}]}'));
  pending[0]!(new Response('{"skills":[]}'));
  pending[1]!(new Response('{"skills":[]}'));
  assert.deepEqual(await first, [{ uid: 'new' }]);
  assert.deepEqual(await other, []);
  const next = sourcesApi.initialSkills('panel');
  assert.notEqual(next, refreshed);
  pending[3]!(new Response('{"skills":[]}'));
  assert.deepEqual(await next, []);
});

test('the start-up preload reads the person\'s skills only when nothing read a list before it', async (t) => {
  const fresh = await import(`./project-sources.ts?preload-${Date.now()}`) as typeof import('./project-sources.ts');
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string) => { paths.push(path); return new Response('{"skills":[]}'); });
  await fresh.sourcesApi.skills('opened-project');
  fresh.sourcesApi.preload();
  assert.deepEqual(paths, ['/api/skills?project=opened-project']);
  const cold = await import(`./project-sources.ts?cold-${Date.now()}`) as typeof import('./project-sources.ts');
  cold.sourcesApi.preload();
  assert.deepEqual(paths, ['/api/skills?project=opened-project', '/api/skills']);
  /* a panel mounted later still asks again: no answer is held in place of a read */
  await fresh.sourcesApi.initialSkills('opened-project');
  assert.equal(paths.length, 3);
});
