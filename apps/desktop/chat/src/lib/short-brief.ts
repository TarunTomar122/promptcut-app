/** Fold the generated direction while keeping notes and the full request available. */
export function shortBrief(prompt: string) {
  const [heading, ...lines] = prompt.split('\n');
  const style = /^Make one editable vertical short in the ([\w ]+) style(?: from my material)?\. Keep it as a single film on the timeline that I can keep editing\.$/.exec(heading)?.[1];
  if (!style || !lines.includes(style + ' direction, as a feel and not a template:')) return null;
  const end = lines.indexOf('Vertical 9:16 unless my notes or my material call for another shape.');
  if (end < 0 || (end + 1 < lines.length && lines[end + 1] !== 'My notes. These win over the style direction:')) return null;
  return { title: style + ' short', notes: lines.slice(end + 2).join('\n'), direction: [heading, ...lines.slice(0, end + 1)].join('\n') };
}
