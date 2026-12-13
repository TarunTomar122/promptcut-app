import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMediaImports, fileImports, ImportUnconfirmed } from './media-imports.ts';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('a batch keeps going on failure, survives a hidden drawer and only retries the failed path once', async () => {
  const sent: string[] = [];
  let reads = 0;
  const queue = createMediaImports(() => { reads++; });
  const hide = queue.subscribe(() => {});
  const requests = ['a', 'b', 'c'].map(name => ({
    source: '/disk/' + name, name, into: 'B-roll',
    async send() {
      sent.push(name);
      if (name === 'b' && sent.length === 2) throw new Error('Drive disconnected');
      return 'assets/B-roll/' + name;
    },
  }));
  queue.add(requests);
  queue.add(requests);
  assert.deepEqual(queue.snapshot().map(e => e.state), ['running', 'queued', 'queued']);
  hide();
  await tick();
  assert.deepEqual(sent, ['a', 'b', 'c']);
  assert.equal(reads, 1);
  assert.equal(queue.snapshot().length, 1);
  const [failed] = queue.snapshot();
  assert.equal(failed!.error, 'Drive disconnected');
  queue.subscribe(() => {});
  queue.retry(failed!.id);
  queue.retry(failed!.id);
  await tick();
  assert.deepEqual(sent, ['a', 'b', 'c', 'b']);
  assert.equal(reads, 2);
  assert.equal(queue.snapshot()[0]?.landed, 'assets/B-roll/b');
});

test('skip queued leaves the running transfer alone and never starts later files', async () => {
  const queue = createMediaImports();
  const sent: string[] = [];
  queue.add(['a', 'b'].map(name => ({
    source: name, name, into: '', async send() { sent.push(name); return name; },
  })));
  queue.remove(new Set(queue.snapshot().map(e => e.id)));
  assert.equal(queue.snapshot()[0]?.state, 'running');
  await tick();
  assert.deepEqual(sent, ['a']);
  assert.deepEqual(queue.snapshot(), []);
});

test('an unknown outcome asks for a listing, never silently resends, and is dismissible', async () => {
  let reads = 0;
  const queue = createMediaImports(() => { reads++; });
  queue.add([undefined, new ImportUnconfirmed()].map((error, i) => ({
    source: 'x' + i, name: 'clip', into: '', async send() { if (error) throw error; return undefined; },
  })));
  await tick();
  assert.equal(reads, 1);
  assert.equal(queue.snapshot().length, 2);
  for (const e of queue.snapshot()) {
    assert.ok(e.unconfirmed);
    queue.retry(e.id);
    assert.equal(queue.snapshot().find(f => f.id === e.id)?.state, 'failed');
    queue.remove(new Set([e.id]));
  }
  assert.deepEqual(queue.snapshot(), []);
});

test('two cameras can send different files of the same name, with the original destination and true progress', async () => {
  const sent: string[] = [];
  const queue = createMediaImports();
  queue.subscribe(() => {});
  const files = ['first', 'second'].map(text => new File([text], 'clip.mp4'));
  queue.add(fileImports(files, 'Day 1', 'assets/Day 1', async ([file], into, progress) => {
    assert.equal(into, 'assets/Day 1');
    progress(0, 0.45);
    sent.push(await file!.text());
    progress(0, 1, into + '/' + sent.length + '.mp4');
  }));
  assert.equal(queue.snapshot()[0]?.ratio, 0.45);
  await tick();
  assert.deepEqual(sent, ['first', 'second']);
  assert.deepEqual(queue.snapshot().map(e => e.landed), ['assets/Day 1/1.mp4', 'assets/Day 1/2.mp4']);
});
