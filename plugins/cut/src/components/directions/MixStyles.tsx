import { Artwork, type Direction } from './Artwork';

export type Ingredient = { style: Direction; role: string };
export type Pair = [Ingredient, Ingredient];

// Keep the full descriptions editable, including conflicting palettes. No cadence or shot list.
export function mixDraft(pair: Pair): Direction {
  const notes = pair.map(({ style, role }) => [
    [role.trim(), style.name].filter(Boolean).join(' · '), style.notes, style.palette.join(' '),
  ].filter(Boolean).join('\n')).join('\n\n');
  const name = pair.map(({ style }) => style.name).join(' + ');
  return { id: 'draft', version: 1, name: name.length <= 54 ? name : '', notes, palette: [] };
}

export function MixStyles({ styles, pair, change }: {
  styles: Direction[]; pair: Pair; change(next: Pair): void;
}) {
  return <div className="bd-mix">
    {pair.map(({ style, role }, i) => {
      const update = (next: Ingredient) => change(i === 0 ? [next, pair[1]] : [pair[0], next]);
      return <section className="bd-form" key={i}>
        <Artwork style={style}/>
        <label>Style {i + 1}
          <select value={style.id} onChange={event => {
            const picked = styles.find(s => s.id === event.target.value);
            if (picked) update({ style: picked, role });
          }}>
            {styles.map(s => <option key={s.id} value={s.id} disabled={s.id === pair[1-i].style.id}>{s.name}</option>)}
          </select>
        </label>
        <label>Where should it appear?
          <input maxLength={90} value={role} onChange={event => update({ style, role: event.target.value })}
            placeholder={i === 0 ? 'e.g. When explaining a concept' : 'e.g. Personal stories and reactions'}/>
        </label>
      </section>;
    })}
  </div>;
}
