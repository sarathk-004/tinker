import type { AiAskRequest, AiAskResponse } from '@tinker/shared';
import { withTransaction } from '../../../infrastructure/database/pool.ts';
import { AppError } from '../../../infrastructure/http/errors.ts';
import { authorizeDiagram } from '../../workspaces/access.ts';
import { getDiagramRow } from '../../diagrams/persistence/diagrams.ts';
import { loadRequirements } from '../../requirements/requirements.ts';
import { requirementsForPrompt } from '../domain/requirements.ts';
import { answerAboutConnections } from '../domain/system-model.ts';
import { answerFromAdvisor, findingsFor, findingsForPrompt, reconcileWithAdvisor } from '../domain/advisor-facts.ts';
import { conversationBelongsTo, recentTurns } from '../persistence/conversations.ts';
import { ProviderError } from '../providers/types.ts';
import { ADVICE_RESPONSE_JSON_SCHEMA, ADVICE_SYSTEM_INSTRUCTION, adviceOutputSchema, analyzeQuestion, buildAdvicePrompt, fallbackAnswer, resolveHighlights, tidyAdviceOutput } from './advice.ts';
import { persistTurn, type AiDeps } from './ai-service.ts';
import { runProvider } from './provider-call.ts';
import { chooseTier } from './router.ts';

const HISTORY_TURNS = 8;

/**
 * POST /v1/diagrams/{id}/ai/ask. Read-only advice: needs only `view` access and NEVER touches the diagram, its revisions or
 * its version. The one thing it stores is the question/answer turn in the caller's own conversation.
 *
 *  authorize -> rate limit -> load -> compute the facts (no model) -> model explains them under a hard deadline
 *  (any provider failure falls back to a computed answer) -> store the turn.
 */
export async function askAdvice(deps: AiDeps, actor: { userId: string }, diagramId: string, request: AiAskRequest): Promise<AiAskResponse> {
  await authorizeDiagram(deps.pool, actor.userId, diagramId, 'view');
  if (request.conversationId && !(await conversationBelongsTo(deps.pool, request.conversationId, diagramId, actor.userId))) {
    throw new AppError('NOT_FOUND', 'Conversation not found.');
  }
  deps.ai.limiter.check(actor.userId);
  const release = deps.ai.concurrency.acquire(actor.userId);
  try {
    const row = await getDiagramRow(deps.pool, diagramId);
    if (!row) throw new AppError('DIAGRAM_NOT_FOUND', 'Diagram not found.');
    const doc = { graph: row.graph, presentation: row.presentation };
    const analysis = analyzeQuestion(doc, request.question);
    const requirements = await loadRequirements(deps.pool, diagramId);
    const requirementsText = requirementsForPrompt(doc, requirements);

    const findings = findingsFor(doc, requirements);
    let answer: string | undefined;
    let source: AiAskResponse['source'] = 'ANALYZER';
    let modelHighlights: string[] = [];
    // How a component is connected, and what should feed it, is answered from the system model: always consistent with the diagram, and no model request is used.
    const connections = answerAboutConnections(doc, request.question, analysis.focusNodeIds);
    if (connections) {
      answer = connections.text;
      analysis.affectedNodeIds = [...new Set([...analysis.affectedNodeIds, ...connections.nodeIds])];
    }
    const fromAdvisor = connections ? null : answerFromAdvisor(findings, request.question);
    if (fromAdvisor) {
      answer = fromAdvisor.text;
      analysis.affectedNodeIds = [...new Set([...analysis.affectedNodeIds, ...fromAdvisor.nodeIds])];
    }
    const providers = await deps.ai.access.providersFor(actor.userId);
    if (!connections && !fromAdvisor && providers.provider.available) {
      const history = request.conversationId ? await recentTurns(deps.pool, request.conversationId, HISTORY_TURNS) : [];
      const prompt = buildAdvicePrompt(doc, analysis, history, request.question, requirementsText, findingsForPrompt(findings));
      if (prompt.ok) {
        try {
          // The daily allowance: when it is used up the question is still answered, by the computed (non-model) analysis.
          await deps.ai.usage.consume(actor.userId, 'AI');
          const out = await runProvider({
            provider: providers.provider,
            request: { tier: chooseTier('ask', request.question, doc.graph.nodes.length), systemInstruction: ADVICE_SYSTEM_INSTRUCTION, content: prompt.content, responseSchema: ADVICE_RESPONSE_JSON_SCHEMA as unknown as Record<string, unknown> },
            deadlineMs: deps.ai.deadlineMs,
            onAttempt: (a) => deps.metric?.('ai provider attempt', { ...a, kind: 'ask', model: deps.ai.model, deadlineMs: deps.ai.deadlineMs }),
            parse: (output) => {
              const parsed = adviceOutputSchema.safeParse(tidyAdviceOutput(output));
              if (!parsed.success) throw new ProviderError('bad_output', 'The AI output did not match the expected format.', parsed.error.issues[0]?.message);
              return parsed.data;
            },
          });
          answer = reconcileWithAdvisor(out.answer, findings);
          source = 'AI';
          modelHighlights = resolveHighlights(doc, out.highlight);
        } catch (error) {
          if (error instanceof AppError && error.code === 'DAILY_LIMIT_REACHED') {
            deps.log?.('ai daily limit reached', { during: 'ask', scope: error.details?.['scope'] });
          } else if (!(error instanceof ProviderError)) throw error;
          else deps.log?.('ai provider failure', { kind: error.kind, detail: error.detail, during: 'ask' });
        }
      }
    }
    // A question about the requirements themselves is answered from the computed checks when the model is off or fails.
    answer ??= fallbackAnswer(doc, analysis, requirements, request.question);

    const affectedNodeIds = [...new Set([...analysis.affectedNodeIds, ...modelHighlights])];
    const stored = await withTransaction(deps.pool, async (tx) => {
      await authorizeDiagram(tx, actor.userId, diagramId, 'view'); // access may have been revoked while we thought
      return persistTurn(tx, {
        conversationId: request.conversationId,
        diagramId,
        userId: actor.userId,
        userText: request.question,
        assistantText: answer,
        metadata: { source, status: 'ADVICE', diagramVersion: row.version, highlight: affectedNodeIds },
      });
    });
    return {
      answer,
      source,
      analysis: { ...analysis, affectedNodeIds },
      conversationId: stored.conversationId,
      messages: stored.messages,
      diagram: { id: diagramId, version: row.version },
    };
  } finally {
    release();
  }
}
