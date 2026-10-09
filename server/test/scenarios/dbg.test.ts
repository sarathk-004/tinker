import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { parseCommand } from '../../src/modules/ai/application/parser.ts';
import { findingsFor } from '../../src/modules/ai/domain/advisor-facts.ts';
import { checkPlan } from '../../src/modules/ai/domain/plan-check.ts';
import { scenario } from './generate.ts';
it('dbg', () => {
  const out: string[] = [];
  for (const seed of [91, 135]) {
    const { doc, history } = scenario(seed);
    const nm = (id: string) => `${doc.graph.nodes.find((n) => n.id === id)?.name}`;
    out.push(`seed ${seed} ${history.join(',')}\n edges: ${doc.graph.edges.map((e) => `${nm(e.sourceNodeId)}>${nm(e.targetNodeId)}`).join('; ')}`);
    for (const f of findingsFor(doc, []).filter((x) => x.rule === 'circular-dependency')) {
      const r = parseCommand(doc, f.prompt!);
      const steps = 'steps' in r ? r.steps : [];
      const c = checkPlan(doc, steps, []);
      out.push(` finding: ${f.title}\n  prompt kind ${r.kind} steps ${JSON.stringify(steps)}\n  resolved ${c.resolved.length} dropped ${c.dropped.join(';')}`);
    }
  }
  writeFileSync('C:/Users/sarat/AppData/Local/Temp/dbg.txt', out.join('\n'));
});
