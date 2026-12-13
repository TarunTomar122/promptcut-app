import assert from 'node:assert/strict';
import test from 'node:test';
import { coversAt, coverProblem, sequenceAt } from './excerpts.ts';

const line = { file:'a.mp4', start:2000, end:3100, text:'A line.', cutaway:{file:'other.mp4',start:400,end:1100,offset:100} };
const next = { file:'b.mp4', start:500, end:1470, text:'Next.' };

test('children follow reordered and repeated excerpts at a nonzero offset', () => {
  const placed = sequenceAt([next,line,next,line], 100);
  assert.deepEqual(placed.map(p => p.at), [100,1070,2170,3140]);
  assert.deepEqual(placed.flatMap(({at,line:l}) => l.cutaway ? [at + l.cutaway.offset] : []), [1170,3240]);
});

test('the leading part of an insert previews on the preceding video and refuses unsafe reorders', () => {
  const clip = { file:'a.mp4', text:'intro', start:100, end:1600 };
  const cutaway = { file:'demo.mp4', start:100, end:1000, offset:-300 };
  const next = { ...clip, file:'b.mp4', cutaway };
  const yes = () => true;
  assert.equal(coverProblem([clip,next],yes),null);
  assert.deepEqual(coversAt([clip,next],0),[{...cutaway, bridge:true, offset:1200, end:400}]);
  assert.deepEqual(coversAt([clip,next],1),[cutaway]);
  assert.ok(coverProblem([next,clip],yes));
  assert.ok(coverProblem([clip,next],p => p !== clip.file));
  assert.ok(coverProblem([{...clip,end:300},next],yes));
  assert.ok(coverProblem([{...clip,cutaway:{...cutaway,offset:500}},next],yes));
  assert.equal(coverProblem([{...clip,cutaway:{...cutaway,offset:300}},next],yes),null);
});
