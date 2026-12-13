import type { Report } from '../../lib/reporting';

export type ChartCategory = Report['categories'][number] & { color: string };

// Fixed by ID, even when sorting, renaming or filtering by period. Avoid indexing
// into the visible rows because their order changes across charts.
const palette = [
  '#60beaa', '#a7a2de', '#cf945e', '#72abd1', '#d58994', '#a0be76',
  '#8d9cc5', '#dfb65a', '#c488b9', '#6fbbb9', '#7ba981', '#d9947a',
  '#82caa8', '#ac98bb', '#a7b5c7', '#c2b682', '#7dacc0',
];

function colorIndex(id: string) {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index++) hash = Math.imul(hash ^ id.charCodeAt(index), 16777619);
  return (hash >>> 0) % palette.length;
}

// Resolve collisions against the complete category directory, never just the
// current period. Custom colors take precedence over automatic assignments.
export function categoryPalette(ids: string[], overrides?: Record<string, string>) {
  const assigned = new Map(Object.entries(overrides ?? {}).filter(([, color]) => /^#[a-f0-9]{6}$/i.test(color)));
  const used = new Set([...assigned.values()].map(color => color.toLowerCase()));
  for (const id of ['', ...ids].sort()) {
    if (assigned.has(id)) continue;
    let index = colorIndex(id);
    for (let step = 0; step < palette.length && used.has(palette[index]); step++) {
      index = (index + 1) % palette.length;
    }
    assigned.set(id, palette[index]);
    used.add(palette[index]);
  }
  return (id: string) => assigned.get(id) ?? palette[colorIndex(id)];
}

export function labelColor(background: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(background.slice(i, i + 2), 16) / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b > .18 ? '#070d0d' : '#fff';
}
