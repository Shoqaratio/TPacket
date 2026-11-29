import { describe, expect, it } from 'vitest';
import { checkActivity, packActivity, unpackActivity, type Activity, type Rubric } from '../src';
import { twoRouters } from './helpers';

const rubric: Rubric = {
  title: 'Routage statique',
  maxScore: 10,
  criteria: [
    { id: 'route', type: 'route_exists', device: 'Router0', destination: '192.168.2.0/24', points: 5 },
    { id: 'conn', type: 'connectivity_test', source: 'PC0', destination: 'PC1', expected: 'success', points: 5, required: true },
  ],
};

function sample(): Activity {
  return {
    manifest: {
      format: 'netactivity',
      schemaVersion: 1,
      title: 'TP routage statique',
      statement: 'Reliez les deux LAN avec des routes statiques.',
      kind: 'exercise',
      locale: 'fr',
      objectives: ['Configurer une route statique'],
      settings: { tutor: false, maxAttempts: 3 },
      skillMap: { route: 'static-routing' },
    },
    initial: structuredClone(twoRouters({ routes: false }).net.serialize()),
    rubric,
    solutions: [{ name: 'reference', project: structuredClone(twoRouters().net.serialize()) }],
  };
}

describe('.netactivity', () => {
  it('round-trips through pack/unpack', () => {
    const files = packActivity(sample());
    expect(Object.keys(files).sort()).toEqual(['activity.json', 'initial.tpacket', 'rubric.json', 'solutions/reference.tpacket']);
    const a = unpackActivity(files);
    expect(a.manifest.title).toBe('TP routage statique');
    expect(a.solutions.map((s) => s.name)).toEqual(['reference']);
    expect(a.rubric.criteria).toHaveLength(2);
  });

  it('a feasible activity passes the author check', () => {
    const c = checkActivity(sample());
    expect(c.problems).toEqual([]);
    expect(c.warnings).toEqual([]);
    expect(c.ok).toBe(true);
    expect(c.solutionReports[0]!.report.score).toBe(10);
    expect(c.initialReport.score).toBeLessThan(10);
  });

  it('flags a wrong solution and a trivial starting topology', () => {
    const a = sample();
    a.solutions = [{ name: 'broken', project: a.initial }];
    a.initial = structuredClone(twoRouters().net.serialize());
    const c = checkActivity(a);
    expect(c.ok).toBe(false);
    expect(c.warnings.join('\n')).toMatch(/already obtains full marks/);
    expect(c.problems.join('\n')).toMatch(/Solution "broken" scores/);
    expect(c.problems.join('\n')).not.toMatch(/already obtains/);
  });

  it('flags a missing solution', () => {
    const a = sample();
    a.solutions = [];
    expect(checkActivity(a).problems).toContain('No reference solution provided.');
  });

  it('rejects unsafe or unexpected paths', () => {
    const files = packActivity(sample());
    expect(() => unpackActivity({ ...files, '../evil.tpacket': '{}' })).toThrow(/unsafe path/);
    expect(() => unpackActivity({ ...files, 'solutions/../x.tpacket': '{}' })).toThrow(/unsafe path/);
    expect(() => unpackActivity({ ...files, 'script.js': '' })).toThrow(/unexpected file/);
  });

  it('rejects invalid manifests, projects and rubrics with a clear message', () => {
    const files = packActivity(sample());
    expect(() => unpackActivity({ ...files, 'activity.json': '{"format":"netactivity","schemaVersion":2}' })).toThrow(/schemaVersion/);
    expect(() => unpackActivity({ ...files, 'activity.json': 'nope' })).toThrow(/not valid JSON/);
    expect(() => unpackActivity({ ...files, 'rubric.json': '{"maxScore":0,"criteria":[]}' })).toThrow(/rubric.json/);
    expect(() => unpackActivity({ ...files, 'initial.tpacket': '{"format":"tpacket","schemaVersion":1,"devices":"x","links":[]}' })).toThrow(/initial.tpacket/);
    const { 'rubric.json': _, ...noRubric } = files;
    expect(() => unpackActivity(noRubric)).toThrow(/missing rubric.json/);
  });

  it('rejects a skillMap pointing to unknown criteria', () => {
    const a = sample();
    a.manifest.skillMap = { nope: 'x' };
    expect(() => packActivity(a)).toThrow(/unknown criteria: nope/);
  });
});
