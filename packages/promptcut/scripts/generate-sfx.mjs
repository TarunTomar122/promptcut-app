// Original Promptcut one-shots. Deterministic PCM synthesis, no samples or network.
import { writeFileSync } from 'node:fs';
const rate = 48000;
const tau = Math.PI * 2;
let seed = 42;
const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
const noise = () => random() * 2 - 1;
const sine = cycles => Math.sin(tau * cycles);
const soft = t => 1 - Math.exp(-t / .001);
const env = (t, decay, attack = .001) => (1 - Math.exp(-t / attack)) * Math.exp(-t / decay);
function make(name, seconds, voice) {
  const n = Math.round(seconds * rate);
  const samples = new Float64Array(n);
  const add = (at, len, fn) => {
    const offset = Math.round(at * rate);
    for (let i = 0; i < Math.min(len * rate, n - offset); i++) {
      samples[i + offset] += fn(i / rate, i / (rate * len)) * Math.min(1, (len * rate - i) / 120);
    }
  };
  voice(add);
  const max = samples.reduce((a,b) => Math.max(a, Math.abs(b)), 0);
  const pcm = Buffer.alloc(44 + n * 2);
  pcm.write('RIFF'); pcm.writeUInt32LE(36 + n * 2,4); pcm.write('WAVEfmt ',8);
  pcm.writeUInt32LE(16,16); pcm.writeUInt16LE(1,20); pcm.writeUInt16LE(1,22);
  pcm.writeUInt32LE(rate,24); pcm.writeUInt32LE(rate * 2,28);
  pcm.writeUInt16LE(2,32); pcm.writeUInt16LE(16,34); pcm.write('data',36); pcm.writeUInt32LE(2*n,40);
  for (let i=0; i<n; i++) pcm.writeInt16LE(Math.round(21000 * samples[i] / max * Math.min(1, (n-i)/500)),44 + 2*i);
  writeFileSync(new URL('../library/sfx/' + name + '.wav', import.meta.url), pcm);
}
// Two independently damped resonances under the plastic switch transient.
function key(add, at, pitch, strength, mouse = false) {
  for (const [offset, f, amp] of [[0,pitch,1],[mouse ? .049 : .036,pitch*1.42,.46]]) {
    add(at + offset, .09, t => strength * amp * (
      noise() * env(t, .0045, .0002) * .87
      + env(t, mouse ? .005 : .011, .0003) * (sine(f*t) + .47*sine(2.31*f*t) + .27*sine(4.17*f*t))
      + .28 * env(t,.017) * sine(f*.39*t)));
  }
}
make('mouse-click',.16, add => key(add,0,1450,1,true));
make('double-click',.29, add => { key(add,0,1260,1,true); key(add,.135,1340,.89,true); });
make('key-press',.19, add => key(add,0,480,1));
make('typing',1.13, add => {
  for (const at of [0,.085,.198,.251,.357,.548,.63,.71,.768,.891,.953])
    key(add,at,320 + 240*random(),.62 + .38*random());
});
make('typewriter',.81, add => {
  for (const at of [0,.105,.238,.38,.58]) {
    key(add,at,655 + 120*random(),.85);
    add(at,.16,t => (.7*noise()+.34*sine(2410*t)+.5*sine(216*t))*env(t,.026,.0005));
  }
});
function bubble(add, at, f, size, gain=1) {
  add(at,size,(t,u) => gain * env(t,.205*size,.003) * (sine(f*t*(1+.91*u))+.12*sine(2.03*f*t*(1+.48*u))));
}
make('bubble',.23, add => bubble(add,0,545,.22));
make('bubble-trail',.53, add => {bubble(add,0,392,.23);bubble(add,.125,554,.2,.8);bubble(add,.232,784,.26,.7);});
make('soft-plop',.29, add => bubble(add,0,217,.28));
make('message',.55, add => {
  add(0,.22,t=>env(t,.051,.003)*sine(739.99*t));
  add(.109,.44,t=>env(t,.094,.005)*(sine(987.77*t)+.18*sine(1975.54*t)));
});
make('success',.86, add => [523.25,659.25,783.99,1046.5].forEach((f,i)=>
  add(i*.084,.60,t=>env(t,.119,.005)*(sine(f*t)+.19*sine(2.01*f*t)))));
make('sparkle',.91, add => [1975.5,2637,3136,3951,3136,4698].forEach((f,i)=>
  add(i*.063,.58,t=>env(t,.102,.002)*(sine(f*t)+.15*sine(1.499*f*t)))));
// A swept noise band and a low resonant body that follows the air across the cut.
function air(add, length, centre, base, range, body) {
  let low = 0, high = 0, phase = 0;
  add(0,length,(t,u) => {
    const k = (u-centre)/(u<centre?centre:1-centre);
    const sweep = Math.exp(-5*k*k);
    const cutoff = base + range*sweep;
    low += (noise() - low)*(1-Math.exp(-tau*cutoff/rate));
    high += (low-high)*(1-Math.exp(-tau*cutoff*.26/rate));
    phase += (62+88*sweep-33*k)/rate;
    return soft(t)*sweep*(low-high + body*sine(phase));
  });
}
make('airy-whoosh',.79,add=>air(add,.79,.58,380,4250,.016));
make('quick-swish',.34,add=>air(add,.34,.44,700,6600,.038));
make('deep-whoosh',.94,add=>air(add,.94,.51,175,980,.16));
make('reverse-riser',1.16,add=>air(add,1.16,.91,160,5700,.07));
make('soft-impact',.57,add=>add(0,.56,t=>env(t,.082,.002)*(sine(78*t+3.2*(1-Math.exp(-t*51)))+.06*noise())));
make('wood-knock',.23,add=>add(0,.22,t=>env(t,.026,.0004)*(sine(322*t)+.62*sine(534*t)+.36*sine(927*t))+.61*noise()*env(t,.004)));
make('paper-flick',.36,add=>{
  air(add,.32,.4,1250,4350,0);
  for(const at of [.02,.052,.079,.132,.168,.246])add(at,.077,t=>.62*noise()*env(t,.009,.0002));
});
