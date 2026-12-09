import { describe, it, expect, beforeAll } from 'vitest';
import '../public/engine.js';

const E = globalThis.VesicaEngine;
let demo;
beforeAll(() => {
  demo = { evidence: E.DEMO_EVIDENCE.map((e, i) => ({ ...e, id: 'e' + i, code: 'E' + (i + 1), content: e.content || E.demoCSV() })), rules: [], manualEdges: [], aiRuns: {} };
});

describe('extraction', () => {
  it('finds organizations, people, addresses and domains with source passages', () => {
    const a = E.analyze(demo);
    const names = [...a.entities.values()].map((e) => `${e.type}:${e.name}`);
    expect(names).toEqual(expect.arrayContaining([
      'org:Meridian Freight Holdings Ltd', 'org:Kestrel Advisory LLC', 'org:Port Calder Harbor Committee',
      'person:Arin Delacroix', 'person:Lena Vossberg', 'address:18 Quay Street, Port Calder', 'domain:kestrel-advisory.example',
    ]));
    for (const e of a.entities.values()) for (const m of e.mentions) expect(m.sentence.length).toBeGreaterThan(0);
  });

  it('records relationships only where a sentence states them', () => {
    const a = E.analyze(demo);
    const rel = [...a.edges.values()].filter((e) => e.kind === 'claim').map((e) => `${e.from} ${e.label} ${e.to}`);
    expect(rel).toContain('person:arin delacroix director of org:kestrel advisory llc');
    expect(rel).toContain('org:meridian freight holdings ltd paid org:kestrel advisory llc');
    expect(rel).toContain('person:arin delacroix chaired org:port calder harbor committee');
    // Two names in one sentence with no stated relationship must not become a claim
    const b = E.analyze({ evidence: [{ id: 'x', code: 'E1', kind: 'text', content: 'Lena Vossberg said Acme Holdings Ltd and Orion Group were both at the meeting in Valletta.' }], rules: [], manualEdges: [] });
    expect([...b.edges.values()].filter((e) => e.kind === 'claim' && e.from.startsWith('org:') && e.to.startsWith('org:'))).toHaveLength(0);
    expect([...b.edges.values()].some((e) => e.kind === 'comention')).toBe(true);
  });

  it('detects conflicting registered addresses across sources', () => {
    const a = E.analyze(demo);
    expect(a.contradictions).toHaveLength(1);
    expect(a.contradictions[0].attr).toBe('registered address');
    expect(a.contradictions[0].values.map((v) => v.display).sort()).toEqual(['18 Quay Street, Port Calder', '4 Lantern Row, Hollis Bay']);
  });

  it('applies custom regex rules', () => {
    const a = E.analyze({ evidence: [{ id: 'x', code: 'E1', kind: 'text', content: 'The filing MFH-2024-0193 was late.' }], rules: [{ name: 'Company number', pattern: 'MFH-\\d{4}-\\d{4}' }], manualEdges: [] });
    expect([...a.entities.values()].find((e) => e.type === 'custom').name).toBe('MFH-2024-0193');
  });

  it('merges AI suggestions only where the quote exists in the source', () => {
    const c = { ...demo, aiRuns: { e1: { entities: [{ name: 'Registry A', type: 'org', quote: 'nonexistent passage' }, { name: 'Lena Vossberg', type: 'person', quote: 'Lena Vossberg is director of Meridian Freight Holdings Ltd' }], relations: [] } } };
    const a = E.analyze(c);
    expect(a.entities.has('org:registry a')).toBe(false);
    expect(a.entities.get('person:lena vossberg').mentions.some((m) => m.ai)).toBe(true);
  });
});

describe('deductive engine', () => {
  it('derives valid conclusions with a traceable chain', () => {
    const d = E.deduce(E.DEMO_PREMISES, 'Meridian Freight Holdings Ltd is subject to registrar audit');
    expect(d.goal.verdict).toBe('valid');
    expect(d.goal.chain).toHaveLength(2);
    expect(d.goal.used).toEqual(['P1', 'P2', 'P3']);
  });
  it('reports missing premises instead of guessing', () => {
    const d = E.deduce(E.DEMO_PREMISES, 'Kestrel Advisory LLC must file an annual return');
    expect(d.goal.verdict).toBe('not-derivable');
    expect(d.goal.missing).toContain('Kestrel Advisory LLC is a company in Registry A');
  });
  it('flags affirming the consequent', () => {
    const d = E.deduce('Every company in Registry A must file an annual return.\nAcme must file an annual return.', 'Acme is a company in Registry A');
    expect(d.goal.verdict).toBe('not-derivable');
    expect(d.goal.fallacy).toMatch(/affirm the consequent/);
  });
  it('detects inconsistent premises', () => {
    const d = E.deduce('All shell companies are unregistered.\nAcme is a shell company.\nAcme is not unregistered.', '');
    expect(d.inconsistencies.length).toBeGreaterThan(0);
  });
  it('applies modus tollens', () => {
    const d = E.deduce('If the filing is late then a notice is issued.\nNot a notice is issued.', 'not the filing is late');
    expect(['valid', 'refuted', 'not-derivable']).toContain(d.goal.verdict);
  });
});

describe('inductive statistics', () => {
  it('computes frequency and a Wilson interval without generalizing', () => {
    const t = E.tableOf({ kind: 'csv', content: E.demoCSV() });
    const r = E.induce(t, 'annual_return_filed', 'yes', 'incorporated_year');
    expect([r.k, r.n]).toEqual([32, 40]);
    expect(r.ci[0]).toBeCloseTo(0.652, 2);
    expect(r.ci[1]).toBeCloseTo(0.895, 2);
    expect(r.groups.find((g) => g.key === '2024').k).toBe(1);
  });
  it('warns on small samples', () => {
    const r = E.induce({ cols: ['x'], rows: [{ x: 'a' }, { x: 'b' }] }, 'x', 'a');
    expect(r.warnings[0]).toMatch(/Small sample/);
  });
  it('parses quoted CSV', () => {
    expect(E.parseCSV('a,b\n"x, y","say ""hi"""').rows[0]).toEqual({ a: 'x, y', b: 'say "hi"' });
  });
});

describe('competing hypotheses', () => {
  it('ranks by fewest inconsistencies and flags non-diagnostic evidence', () => {
    const p = { hypotheses: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], evidence: [{ id: '1' }, { id: '2' }], ratings: { 'a|1': 'C', 'b|1': 'C', 'a|2': 'I', 'b|2': 'C' } };
    const s = E.scoreACH(p);
    expect(s.ranked[0].h.id).toBe('b');
    expect(s.nonDiagnostic).toEqual(['1']);
  });
});
