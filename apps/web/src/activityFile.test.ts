import { addDevice, createProject, packActivity, type Activity } from '@tpacket/engine';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { describe, expect, it } from 'vitest';
import { activityFromZip, activityToZip } from './activityFile';

function sample(): Activity {
  const initial = createProject('Départ');
  const solution = createProject('Solution');
  addDevice(solution, 'PC', 0, 0);
  return {
    manifest: { format: 'netactivity', schemaVersion: 1, title: 'Ajouter un PC', statement: 'Ajoutez un PC.', kind: 'exercise', locale: 'fr' },
    initial,
    rubric: { maxScore: 10, criteria: [{ id: 'pc', type: 'device_count', kind: 'host', min: 1, points: 10, required: true }] },
    solutions: [{ name: 'reference', project: solution }],
  };
}

/** The sample as ZIP entries, so tests can add extra entries. */
function entries(): Zippable {
  return Object.fromEntries(Object.entries(packActivity(sample())).map(([p, t]) => [p, strToU8(t)]));
}

describe('.netactivity archives', () => {
  it('round-trips through a real ZIP', () => {
    const a = activityFromZip(activityToZip(sample()));
    expect(a.manifest.title).toBe('Ajouter un PC');
    expect(a.solutions).toHaveLength(1);
    expect(a.solutions[0]!.project.devices).toHaveLength(1);
    expect(a.initial.devices).toHaveLength(0);
  });

  it('ignores macOS clutter and directory entries', () => {
    const zip = zipSync({ ...entries(), '__MACOSX/._activity.json': strToU8('x'), '.DS_Store': strToU8('x'), 'solutions/': new Uint8Array() });
    expect(activityFromZip(zip).manifest.title).toBe('Ajouter un PC');
  });

  it('rejects garbage and unexpected entries', () => {
    expect(() => activityFromZip(strToU8('not a zip'))).toThrow(/Not a valid .netactivity archive/);
    expect(() => activityFromZip(zipSync({ ...entries(), 'evil.js': strToU8('x') }))).toThrow(/unexpected file evil.js/);
  });

  it('rejects archives with too many entries', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}.txt`, strToU8('x')]));
    expect(() => activityFromZip(zipSync(many))).toThrow(/too many files/);
  });
});
