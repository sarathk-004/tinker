import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Finding } from '@tinker/shared';
import type { DiagramDoc } from '../../src/modules/diagrams/domain/index.ts';
import { fallbackFor } from '../../src/modules/ai/application/fallback.ts';
import { parseCommand } from '../../src/modules/ai/application/parser.ts';
import { findingsFor } from '../../src/modules/ai/domain/advisor-facts.ts';
import { BLUEPRINTS, planBlueprint } from '../../src/modules/ai/domain/blueprints.ts';
import { fixFinding } from '../../src/modules/ai/domain/finding-fixers.ts';
import { checkPlan } from '../../src/modules/ai/domain/plan-check.ts';
import { buildAliases, executePlan, type PlanStep } from '../../src/modules/ai/domain/plan.ts';
import { typeOfNode } from '../../src/modules/ai/domain/system-model.ts';
import { CATALOGUE, makeDoc, scenario } from './generate.ts';

const SEEDS = Number(process.env.SCENARIOS ?? 120);

/** The deterministic way to fix a finding: its own request when the parser understands it, else the advisor's fixer. */
function routeFor(doc: DiagramDoc, f: Finding): { via: string; steps: PlanStep[] } | null {
  // What the app really sends: the finding's own request, understood by the parser with no model.
  if (f.prompt) {
    const r = parseCommand(doc, f.prompt);
    if (r.kind === 'steps' || r.kind === 'propose') return { via: 'prompt', steps: r.steps };
  }
  const fix = fixFinding(doc, f);
  if (fix) return { via: 'fixer', steps: fix.steps };
  return null;
}

describe('the catalogue: every component classifies as what it is', () => {
  it.each(CATALOGUE.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    expect(typeOfNode(makeDoc([c]).graph.nodes[0]!)).toBe(c.expect);
  });
});

describe(`scenarios (${SEEDS} generated diagrams)`, () => {
  const stats = new Map<string, { total: number; routed: number; closed: number; unrunnable: number; worse: number; examples: number[]; worseBy: string[] }>();
  const failures: string[] = [];
  const entry = (rule: string) => {
    if (!stats.has(rule)) stats.set(rule, { total: 0, routed: 0, closed: 0, unrunnable: 0, worse: 0, examples: [], worseBy: [] });
    return stats.get(rule)!;
  };

  it('every invariant holds on every generated diagram', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { doc, history } = scenario(seed);
      const tag = `seed ${seed} [${history.join(', ') || 'untouched'}]`;
      try {
        // 1. The review never fails, and its findings are distinct.
        const findings = findingsFor(doc, []);
        expect(new Set(findings.map((f) => f.id)).size, `${tag}: finding ids`).toBe(findings.length);

        // 2. Every finding has a deterministic way out, the way out runs, fixes the finding, and creates no new serious problem.
        for (const f of findings) {
          const s = entry(f.rule);
          s.total++;
          const route = routeFor(doc, f);
          if (!route) {
            if (s.examples.length < 3) s.examples.push(seed);
            continue;
          }
          s.routed++;
          const check = checkPlan(doc, route.steps, []);
          if (!check.runnable) {
            s.unrunnable++;
            if (s.examples.length < 3) s.examples.push(seed);
            continue;
          }
          if (check.resolved.some((x) => x.rule === f.rule && x.title === f.title)) s.closed++;
          else if (s.examples.length < 3) s.examples.push(seed);
          if (check.introduced.length > 0) {
            s.worse++;
            if (s.worseBy.length < 3) s.worseBy.push(`seed ${seed}: ${check.introduced.map((x) => x.title).join(' | ')}`);
          }
        }

        // 3. A vague request always gets an answer, and a proposed plan can be played.
        const fb = fallbackFor(doc, 'make it better', []);
        expect((fb as { question: string }).question.length, `${tag}: fallback text`).toBeGreaterThan(10);
        if (fb.kind === 'propose') expect(executePlan(doc, fb.steps, buildAliases(doc), randomUUID).ok, `${tag}: fallback plan runs`).toBe(true);

        // 4. "Connect everything" and "fix the connections" only produce plans that run and create no wrong connection.
        for (const text of ['connect the components logically', 'fix the connections']) {
          const r = parseCommand(doc, text);
          if (r.kind === 'steps' || r.kind === 'propose') {
            const c = checkPlan(doc, r.steps, []);
            expect(c.runnable, `${tag}: "${text}" runs`).toBe(true);
            expect(c.dropped, `${tag}: "${text}" drops nothing`).toEqual([]);
          }
        }

        // 5. Building a well-known system on top of the diagram runs and creates no wrong connection.
        for (const b of BLUEPRINTS) {
          const plan = planBlueprint(doc, b);
          if (plan.steps.length === 0) continue;
          const c = checkPlan(doc, plan.steps, []);
          expect(c.runnable, `${tag}: blueprint ${b.id} runs`).toBe(true);
          expect(c.dropped, `${tag}: blueprint ${b.id} drops nothing`).toEqual([]);
        }
      } catch (e) {
        failures.push(`${tag}: ${(e as Error).message.split('\n')[0]}${failures.length === 0 ? `\n${(e as Error).stack?.split('\n').slice(1, 7).join('\n')}` : ''}`);
      }
    }
    if (failures.length > 0) console.log(`INVARIANT FAILURES (${failures.length})\n${failures.slice(0, 12).join('\n')}`);
    expect(failures.length, failures.slice(0, 5).join('\n')).toBe(0);
  }, 600_000);

  it('coverage: how many findings of each kind have a deterministic fix that works', () => {
    const rows = [...stats.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const lines = rows.map(([rule, s]) => `${rule.padEnd(32)} total ${String(s.total).padStart(4)}  routed ${String(s.routed).padStart(4)}  fixed ${String(s.closed).padStart(4)}  unrunnable ${s.unrunnable}  made-worse ${s.worse}  e.g. seeds ${s.examples.join(',')}${s.worseBy.length ? '\n      worse: ' + s.worseBy.join('\n             ') : ''}`);
    if (process.env.SCENARIO_REPORT) writeFileSync(process.env.SCENARIO_REPORT, `${lines.join('\n')}\n`);
    expect(rows.length).toBeGreaterThan(0);
    // The promises, rule by rule: every finding has a deterministic route, it runs, it fixes the finding, and it creates no new serious problem.
    // A few fixes make progress without closing the finding (one more service moved off a shared database); they must close most of them.
    const PROGRESSIVE = new Set(['shared-database', 'bypasses-gateway']);
    for (const [rule, s] of rows) {
      expect(s.routed, `${rule}: findings with no deterministic route (seeds ${s.examples.join(',')})`).toBe(s.total);
      expect(s.unrunnable, `${rule}: fixes that cannot be played`).toBe(0);
      expect(s.worse, `${rule}: fixes that create a new serious problem (${s.worseBy.join(' / ')})`).toBe(0);
      if (PROGRESSIVE.has(rule)) expect(s.closed / s.total, `${rule}: fixes that close the finding`).toBeGreaterThan(0.6);
      else expect(s.closed, `${rule}: fixes that do not close the finding (seeds ${s.examples.join(',')})`).toBe(s.total);
    }
  });
});
