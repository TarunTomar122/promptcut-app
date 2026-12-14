import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { creatorLink, studyCreator, savedCreators, removeCreator } from '../creator-styles.mjs';

test('creator references use public channel and video URLs, with tracking removed', () => {
  for (const url of ['https://youtu.be/d2jE022Zg6M?si=abc','youtube.com/watch?v=d2jE022Zg6M','www.youtube.com/shorts/d2jE022Zg6M']) {
    assert.equal(creatorLink(url).url, 'https://www.youtube.com/shorts/d2jE022Zg6M');
  }
  assert.equal(creatorLink('youtube.com/@aliabdaal/videos').url, 'https://www.youtube.com/@aliabdaal/shorts');
  assert.equal(creatorLink('https://m.youtube.com/channel/UCabc/shorts').channel, true);
  assert.equal(creatorLink('instagram.com/reel/DaClEhzB5WC/?test=3').url,'https://www.instagram.com/reel/DaClEhzB5WC/');
  for (const value of [undefined, '', 'file:///a', 'youtube.com.attacker.invalid/@user', 'https://user@youtube.com/@name',
    'http://localhost/shorts/d2jE022Zg6M','https://youtube.com/@a%2Fb', 'https://youtube.com/playlist?list=x']) {
    assert.throws(() => creatorLink(value), /public YouTube/);
  }
});

test('study two channel videos once, persist across reads, deduplicate and remove only this card', async t => {
  const dir = await mkdtemp(join(tmpdir(),'creator-test-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const roots = [];
  const recent = async () => ['d2jE022Zg6M','vVvPtfCukBE'].map(id => creatorLink('youtu.be/'+id));
  const measure = async (root,ref) => {
    roots.push(root);
    return { name:'Cleo Abram', rate:8, example:{ ...ref, title:'Demo', observation:'8 cuts per minute.' } };
  };
  const card = await studyCreator('youtube.com/@cleoabram', { dir, recent, measure });
  assert.equal(card.examples.length,2);
  assert.deepEqual(await savedCreators(dir), [card]);
  for (const root of roots) await assert.rejects(readdir(root), { code:'ENOENT' });
  const again = await studyCreator('https://youtube.com/@cleoabram/shorts?utm_medium=abc', { dir, recent, measure });
  assert.equal(again.id,card.id);
  const other = await studyCreator('youtu.be/d2jE022Zg6M', { dir, measure });
  assert.equal(other.examples.length,1);
  assert.equal((await savedCreators(dir)).length,2);
  await assert.rejects(removeCreator('../outside',dir));
  await removeCreator(card.id,dir);
  assert.deepEqual(await savedCreators(dir),[other]);
});

test('failed and cancelled studies leave no creator or temporary footage', async t => {
  const dir = await mkdtemp(join(tmpdir(),'creator-test-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const c = new AbortController();
  let temp;
  for (const stop of [false,true]) {
    await assert.rejects(studyCreator('youtu.be/d2jE022Zg6M', { dir, signal:c.signal, measure:async root => {
      temp=root;
      if (stop) c.abort();
      throw new Error('test failure');
    }}),stop ? { name:'AbortError' } : /test failure/);
    await assert.rejects(readdir(temp), {code:'ENOENT'});
    assert.deepEqual(await savedCreators(dir),[]);
  }
});
