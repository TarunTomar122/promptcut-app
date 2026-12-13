import test from 'node:test';
import assert from 'node:assert/strict';
import { accentOf, cells, reelBands, speechBands, readSheet } from '../visual.mjs';
import { DEFAULT_RECIPE } from '../reel/reference.mjs';
import { buildReel, reelTiming } from '../reel/build.mjs';
import { supplyLabels } from '../reel/plan.mjs';
import { localArrangement, placeOnFilm, withArrangement } from '../arrange.mjs';
import { timelineCaptionVtt } from '../layers.mjs';
import { parseStyle } from '../like-video/reference.mjs';
import { modulesFor } from '../like-video/plan.mjs';

const row = (frame, x, y, text, w = 35, h = 4) => ({ frame, x, y, w, h, text });
test('listen to the recurring speech band, ignoring a headline, a watermark and screenshot rows', () => {
  const text = [];
  for (let i = 0; i < 5; i++) {
    text.push(row(i, 48, 24, 'Every day'), row(i, 50, 86, 'logo'), row(i, 32, 64+i%2, ['one','two','three','four','five'][i]));
  }
  for (let i = 0; i < 28; i++) text.push(row(5, 50, i*3, 'screen '+i));
  const found = speechBands({ text });
  assert.equal(found.line, 64);
  assert.equal(found.x, 32);
  assert.equal(found.opening, 24);
  assert.equal(speechBands({text: text.filter(t => t.x !== 32)}), null);
});
test('changing clocks and frame IDs do not stand in for spoken words', () => {
  assert.equal(speechBands({ text: Array.from({length:6}, (_,i) => row(i,50,55,'08:1'+i)) }), null);
  assert.deepEqual(cells([[0,0,.02,.02,'12']],3,2), []);
  const [b] = cells([[.75,.56,.10,.06,'hello']],3,2);
  assert.equal(b.frame,5);
  assert.equal(Math.round(b.y),18);
});
test('new Reel pattern supplies positions only, and uses the user’s activity labels', () => {
  const recipe = reelBands({ text: [
    row(0,23,28,'other creator',36,9), row(0,28,40,'private label',38,8),
    row(1,22,63,'10:59am'),row(1,75,63,'a sponsor'),row(2,22,63,'1:08pm'),
  ]}, DEFAULT_RECIPE);
  assert.equal(recipe.title.align,'left');
  assert.equal(recipe.labels.layout,'sides');
  assert.equal(recipe.labels.line,63);
  assert.equal(recipe.labels.right,'activity');
  assert.doesNotMatch(JSON.stringify(recipe),/other creator|private label|a sponsor/);
  const plan = { title:'Studio hours', shots:[{clip:'C2'},{clip:'C1'}] };
  supplyLabels(plan,{recipe,brief:'Shot 1: Colour check\nShot 2: Lunch',clips:[],timing:{length:9}});
  assert.deepEqual(plan.shots.map(s => s.activity),['Colour check','Lunch']);
  assert.equal(plan.title,'Studio hours');
  assert.equal(reelBands({text:[]}, DEFAULT_RECIPE),null);
});
test('per-word cues keep small gaps covered, with bounded placement', () => {
  const parsed = parseStyle(JSON.stringify({frames:'FF',captions:{style:'bold',line:39,center:29,perWord:true},punchIns:false,titleCards:false,look:{preset:'none',warmth:0}}),2);
  const type = modulesFor({...parsed,music:{},broll:{}}).modules.captions;
  const vtt = timelineCaptionVtt({clipSpan:()=>({from:0,to:5,length:5,speed:1})},[{}],[
    {text:'we',start:.1,end:.3},{text:'learn',start:.55,end:.9},{text:'together',start:2,end:3},
  ],0,5,'bold',type);
  assert.match(vtt,/--> 00:00:00.550 line:39%,center position:29% align:center size:52%/);
  assert.equal(vtt.match(/-->/g).length,3);
  assert.doesNotMatch(vtt,/--> 00:00:02.000/);
});
test('local inserts use different speech beats and muted footage, plus still images, without covering the opening', () => {
  const words='go go go go go go go go'.split(' ').map((text,start) => ({text,start,end:start+.8}));
  const lines=[{text:'go again',words}];
  const sheets = [{path:'assets/clip.mp4',still:false,duration:1.4,aspect:1.8},{path:'assets/picture.png',still:true,aspect:1.6}];
  const result = localArrangement(sheets, lines, 8, 55);
  const shots = placeOnFilm(result.placed.map(p=>({...p,anchor:'go again'})),lines,8);
  assert.equal(shots.length,2);
  assert.ok(shots[0].at > 0 && shots[0].length <= 1.4 && shots[1].at >= shots[0].at + shots[0].length);
  const film = withArrangement({stage:{w:540,h:960},tracks:[]}, shots);
  assert.equal(film.tracks[0].clips[0].volume,0);
  assert.match(film.tracks[0].clips[0].style,/width: 486px/);
  const low = localArrangement(sheets, lines, 8, 78, .58).placed[0];
  assert.ok(low.inset >= .58 && low.inset + low.maxHeight <= .73);
  assert.equal(localArrangement(sheets, lines, 8, 78, .72).placed[0].inset, undefined);
  assert.equal(localArrangement(sheets,lines,.45).placed.length,0);
});
test('the same media gets different holds for sparse and dense cutaway references', () => {
  const sheets = [{ path: 'chart.png', still: true }, { path: 'demo.mp4', duration: 3 }];
  const words = Array.from({ length: 10 }, (_,start) => ({ start, text: 'word', end: start + .8 }));
  const holds = share => localArrangement(sheets, [{ words }], 10, undefined, undefined, share).placed.map(p => p.length);
  assert.deepEqual(holds(.3), [1.5, 1.5]);
  assert.deepEqual(holds(.5), [2.5, 2.5]);
  assert.deepEqual(holds(null), [3, 3]);
});
test('cancelled reference reads stop immediately', async () => {
  await assert.rejects(readSheet('unused',3,2,AbortSignal.abort()),{name:'AbortError'});
});

test('caption colour comes from repeated strokes, independent of hue', () => {
  const band = [0,1,2].map(frame => row(frame,50,50,'hey',28,6));
  for (const color of [[248,76,91],[76,179,255],[255,182,61]]) {
    const pixels = Buffer.alloc(720*800*3);
    for (let frame = 0; frame < 2; frame++) {
      for (let y = 197; y < 204; y++) for (let x = 104; x < 136; x+=2) {
        pixels.set(color,(y*720 + x + 240*frame)*3);
      }
      const expected = frame ? '#' + Buffer.from(color).toString('hex') : null;
      assert.equal(accentOf(pixels,band),expected);
    }
  }
});

test('one large opening line can be a title, persistent branding and decimals are not diary text', () => {
  const headline = row(0,50,30,'DAY ONE',52,8);
  assert.equal(reelBands({text: [headline]}, DEFAULT_RECIPE).title.shots, 1);
  assert.equal(reelBands({text: [headline, {...headline, frame: 1}]}, DEFAULT_RECIPE), null);
  assert.equal(reelBands({text: [row(1,50,50,'2.35'), row(2,50,50,'4.98')]}, DEFAULT_RECIPE), null);
});

test('a silent continuous reference keeps a readable opening, with no borrowed audio', () => {
  const recipe = reelBands({text:[row(0,50,34,'Outdoors',60,8)]}, DEFAULT_RECIPE);
  const timing = reelTiming({grid:null,flash:null,length:12,songDuration:12,cuts:[]});
  const source = {id:'C1',kind:'video',duration:13,path:'assets/take.mp4'};
  const plan = {title:'Studio hours',flashes:[],shots:[{clip:'C1',from:0,beats:timing.budget}],ending:''};
  const film = buildReel({plan,recipe,timing,clips:new Map([['C1',source]]),song:null,refCuts:[]});
  assert.ok(film.titleEnd >= 1 && film.titleEnd <= 3);
  assert.match(film.vtt,/<c.title>studio\s+hours<\/c>/);
  assert.match(film.vtt,/line:34%,center/);
  const stacked = reelBands({ text: [row(0,50,29,'one',42,9),row(0,50,42,'two',42,9),row(0,50,55,'three',42,9)] }, DEFAULT_RECIPE);
  const diary = buildReel({plan:{...plan,title:'A day at the bench'},recipe:stacked,timing,clips:new Map([['C1',source]]),song:null,refCuts:[]});
  assert.match(diary.vtt,/<c.title>a day\nat the\nbench<\/c>/);
  assert.equal(film.value.tracks.some(t=>t.attrs.title==='Music'||t.muted),false);
});
