import city from './street.webp';
import lunch from './food.webp';
import first from './13-2329.jpg';
import pear from './orchard.webp';
import colour from './14-2383.jpg';

export type Direction = {
  version: number; id: string; name: string; notes: string; palette: string[]; thumbnail?: string; images?: string[];
};

// An illustrative projection, not a particular model's embeddings.
function WordMap() {
  return <svg viewBox="0 0 400 225" className="bd-map">
    {[[202, 140], [330, 76]].map(([x,y], group) => (
      <g key={group} fill={group ? '#007f72' : '#345ef6'}>
        {Array.from({length: 60}, (_, i) => {
          const angle = 2.4 * i;
          const radius = 7 * Math.sqrt(i);
          const cx = x + Math.cos(angle) * radius;
          const cy = y + Math.sin(angle) * radius * .72;
          return <circle key={i} cx={cx} cy={cy} r={i % 4 === 0 ? 2.7 : 1.75}
            opacity={.23 + .12 * (i % 5)} style={{
              ['--dx' as string]: ((i * 23 + group * 8) % 130 + 197 - cx) + 'px',
              ['--dy' as string]: ((i * 37) % 94 + 63 - cy) + 'px',
              animationDelay: (i % 11) * 26 + 260 + 'ms'}}/>;
        })}
        <circle cx={x} cy={y} r="5.5" stroke="white" strokeWidth="1.8"/>
      </g>
    ))}
  </svg>;
}

// Original motion studies. The art is only used by the chooser.
export function Artwork({ style, poster, motion }: { motion?: boolean; style: Direction | null; poster?: string }) {
  const id = style?.id ?? 'auto';
  const cover = poster || style?.images?.[0] || style?.thumbnail;
  const palette = style?.palette ?? [];
  return <div className="bd-art" data-study={id} data-motion={motion ? 'play' : undefined} aria-hidden>
    {id === 'atlas' ? <>
      <div className="bd-head">They <em>switched</em> film.</div>
      <div className="bd-proof">
        <figure><img alt="" src={first}/><figcaption>01　Black &amp; white</figcaption></figure>
        <figure><img alt="" src={colour}/><figcaption>02　Colour</figcaption></figure>
      </div>
      <small className="bd-source">NASA　 /　 APOLLO 8</small>
    </> : id === 'folio' ? <>
      <div className="bd-print"><img alt="" src={pear}/></div>
      <small className="bd-issue">Orchard notes</small>
      <div className="bd-head">In<br/><i>season.</i></div>
      <small className="bd-credit">The pear</small>
    </> : id === 'byte' ? <>
      <div className="bd-code"><b>0.1</b> + <b>0.2</b> === <b>0.3</b></div>
      <div className="bd-bug">
        <svg viewBox="0 0 16 16" fill="currentColor">
          <path fillRule="evenodd" d="M4 1h8v1h2v2h1v7h-2v1h-2v3H9v-2H8v2H6v-2H5v2H4v-3H3v-1H1V4h1V2h2ZM3 6v3h4V6ZM9 6v3h4V6Zm-2 4v2h2v-2Z"/>
        </svg>
        false
      </div>
      <div className="bd-result">0.3000000000000000<b>4</b></div>
    </> : id === 'vector' ? <>
      <WordMap/>
      <small className="bd-issue">Embeddings</small>
      <div className="bd-head">Nearby<br/>meanings</div>
      <div className="bd-word">coffee</div><div className="bd-word">latte</div>
      <div className="bd-word">cloud</div><div className="bd-word">rain</div>
      <div className="bd-key">Illustrative projection</div>
    </> : id === 'diary' ? <>
      <div className="bd-day"><img src={city} alt=""/></div>
      <div className="bd-meal"><img src={lunch} alt=""/></div>
      <div className="bd-memo">rainy day,<br/>hot ramen.</div>
      <svg className="bd-heart" viewBox="0 0 100 70" stroke="currentColor" strokeWidth="4" strokeLinecap="round" fill="none">
        <path pathLength="1" d="M55 59C-21 16 33 1 49 33C62 -12 101 5 55 59L49 63"/>
      </svg>
    </> : cover ? <img alt="" src={cover} className="bd-custom"/> : <>
      <div className="bd-paper" style={palette.length > 1 ? {background: 'linear-gradient(120deg,' + palette.join(',') + ')'} : undefined}/>
      <span>{style?.name || 'Free direction'}</span>
    </>}
  </div>;
}

export async function thumbnail(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  const k = Math.min(1, 800 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * k));
  canvas.height = Math.max(1, Math.round(image.height * k));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.82);
  // Representative colours from the image. Avoid near-duplicates in the swatches.
  const bins = new Map<number, number[]>();
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 0; i < data.length; i += 68) {
    const key = (data[i] >> 5) * 64 + (data[i + 1] >> 5) * 8 + (data[i + 2] >> 5);
    const bucket = bins.get(key) ?? [0, 0, 0, 0];
    for (let j = 0; j < 3; j++) bucket[j] += data[i+j];
    bucket[3]++;
    bins.set(key, bucket);
  }
  const colours: number[][] = [];
  for (const b of [...bins.values()].sort((a,b) => b[3] - a[3])) {
    const rgb = b.slice(0,3).map(v => Math.round(v / b[3]));
    if (colours.every(c => Math.hypot(...c.map((v,j) => v-rgb[j])) > 56)) colours.push(rgb);
    if (colours.length === 5) break;
  }
  return { url, palette: colours.map(c => '#' + c.map(v => v.toString(16).padStart(2,'0')).join('')) };
}
