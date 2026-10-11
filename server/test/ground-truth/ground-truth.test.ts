import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectSystem } from '../../src/modules/github/repo-detect.ts';
import type { RepoSnapshot } from '../../src/modules/github/repo-reader.ts';
import { suggestWiring } from '../../src/modules/ai/domain/wiring.ts';
import { makeDoc } from '../scenarios/generate.ts';

/**
 * Real repositories, checked by hand against their documented architecture. The recorded snapshots (what tinker reads of each repository)
 * never change, so these run offline. For each, the connections tinker draws are compared with the real ones:
 *   precision  every drawn connection must be a real one (or an allowed one the files plainly show). This must be 1: a drawn connection that
 *              is not real is the flaw this exists to catch.
 *   recall     how many of the real connections tinker draws. Reading configuration cannot see everything (service addresses written in code),
 *              so this is measured and held at a floor that can only go up.
 * `npx tsx scripts/record-repo.ts owner/repo` re-records a snapshot; the truth files are in ./truth, each saying where its truth comes from.
 */
interface Truth {
  snapshot: string;
  source: string;
  mustHave: string[];
  mustNotHave: string[];
  edges: Array<[string, string]>;
  allowed: Array<[string, string]>;
  allowTo: string[];
  notTrue: Array<[string, string]>;
  minRecall: number;
}

const truthDir = new URL('./truth/', import.meta.url);
const truths = readdirSync(truthDir)
  .filter((f) => f.endsWith('.json'))
  .sort();
const report: string[] = [];
const key = (a: string, b: string) => `${a} -> ${b}`;

describe('real repositories, checked by hand', () => {
  for (const file of truths) {
    const truth = JSON.parse(readFileSync(new URL(file, truthDir), 'utf8')) as Truth;
    it(`${file.replace('.json', '')}: every drawn connection is real, and the real ones are found`, () => {
      const snap = JSON.parse(readFileSync(new URL(`./snapshots/${truth.snapshot}.json`, import.meta.url), 'utf8')) as RepoSnapshot;
      const d = detectSystem(snap);
      const name = new Map(d.components.map((c) => [c.key, c.name]));
      const drawn = d.edges.map((e) => [name.get(e.from)!, name.get(e.to)!] as const);
      const real = new Set(truth.edges.map(([a, b]) => key(a, b)));
      const allowed = new Set(truth.allowed.map(([a, b]) => key(a, b)));

      const invented = drawn.filter(([a, b]) => !real.has(key(a, b)) && !allowed.has(key(a, b)) && !truth.allowTo.includes(b)).map(([a, b]) => key(a, b));
      const forbidden = drawn.filter(([a, b]) => truth.notTrue.some(([x, y]) => x === a && y === b)).map(([a, b]) => key(a, b));
      const found = [...real].filter((e) => drawn.some(([a, b]) => key(a, b) === e));
      const recall = found.length / real.size;
      const missingComponents = truth.mustHave.filter((c) => !d.components.some((x) => x.name === c));
      const unwanted = truth.mustNotHave.filter((c) => d.components.some((x) => x.name === c));

      // For comparison, how good would tinker's rule-based guesses be on the same components with no files to read? (Reported, never drawn as facts.)
      const guessDoc = makeDoc(d.components.map((c) => ({ name: c.name, kind: c.kind, technology: c.technology ?? null })));
      const nameOf = new Map(guessDoc.graph.nodes.map((n) => [n.id, n.name]));
      const guesses = suggestWiring(guessDoc).edges.map((e) => key(nameOf.get(e.source)!, nameOf.get(e.target)!));
      const guessRight = guesses.filter((g) => real.has(g) || allowed.has(g)).length;

      report.push(`${file.replace('.json', '').padEnd(24)} drawn ${String(drawn.length).padStart(3)}  invented ${invented.length}  recall ${found.length}/${real.size} (${(recall * 100).toFixed(0)}%)  floor ${(truth.minRecall * 100).toFixed(0)}%   | rule-based guesses on the same components: ${guesses.length} drawn, ${guessRight} real (${guesses.length ? Math.round((guessRight / guesses.length) * 100) : 0}% precise)`);
      expect(invented, `connections tinker drew that are not real (${file})`).toEqual([]);
      expect(forbidden, `connections known to be false (${file})`).toEqual([]);
      expect(missingComponents, `components that should have been found (${file})`).toEqual([]);
      expect(unwanted, `components that do not exist (${file})`).toEqual([]);
      expect(recall, `recall (${file}): found ${found.length} of ${real.size}`).toBeGreaterThanOrEqual(truth.minRecall);
    });
  }

  it('report', () => {
    if (process.env['SCENARIO_REPORT']) writeFileSync(`${process.env['SCENARIO_REPORT']}.groundtruth`, `${report.join('\n')}\n`);
    expect(truths.length).toBeGreaterThanOrEqual(7);
  });
});
