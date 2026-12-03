/**
 * Which of a row of tabs show in the room the bar has, the rest going to its More menu (components/InspectorTabBar).
 * All of them when they fit; otherwise as many as fit in order beside the More button, and the tab shown always among
 * them (it takes the place of the last ones that fit). Indexes in their order.
 */
export function shownTabs(widths: readonly number[], room: number, more: number, active: number): number[] {
  const total = widths.reduce((sum, w) => sum + w, 0);
  if (total <= room + 0.5) return widths.map((_, i) => i);
  const shown: number[] = [];
  let used = more;
  for (let i = 0; i < widths.length; i++) {
    if (used + widths[i]! > room + 0.5) break;
    shown.push(i);
    used += widths[i]!;
  }
  if (active >= 0 && active < widths.length && !shown.includes(active)) {
    while (shown.length && used + widths[active]! > room + 0.5) used -= widths[shown.pop()!]!;
    shown.push(active);
  }
  return shown.sort((a, b) => a - b);
}
