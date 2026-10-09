import {
  commandResponseSchema,
  deleteDiagramResponseSchema,
  diagramDetailSchema,
  diagramListResponseSchema,
  ERROR_RETRY_POLICY,
  aiAskResponseSchema,
  aiCommandResponseSchema,
  conversationResponseSchema,
  conversationListResponseSchema,
  speakResponseSchema,
  aiKeyStatusSchema,
  revisionListResponseSchema,
  errorEnvelopeSchema,
  meResponseSchema,
  avatarResponseSchema,
  addMemberResponseSchema,
  deletedResponseSchema,
  updatedResponseSchema,
  removedResponseSchema,
  workspaceDetailSchema,
  projectListResponseSchema,
  projectSummarySchema,
  diagramCardsResponseSchema,
  overviewSchema,
  requirementSchema,
  requirementListResponseSchema,
  type Requirement,
  type CreateRequirementRequest,
  type UpdateRequirementRequest,
  type Overview,
  type ProjectSummary,
  type ProjectCover,
  type DiagramCard,
  type WorkspaceDetail,
  type UpdateWorkspaceRequest,
  type AddMemberRequest,
  deleteAvatarResponseSchema,
  type AvatarResponse,
  workspaceSummarySchema,
  type AiAskResponse,
  type AiKeyStatus,
  type AiCommandResponse,
  type CommandResponse,
  type ConversationResponse,
  type ConversationListResponse,
  type DeleteDiagramResponse,
  type DiagramDetail,
  type DiagramListResponse,
  type ErrorCode,
  type MeResponse,
  type WorkspaceSummary,
  type RevisionListResponse,
  type SpeakResponse,
} from '../contracts';

/** Minimal shape of a runtime schema (the contracts' Zod schemas satisfy it), so this file needs no direct Zod import. */
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** An error answered by the API (or a transport failure) in a shape the UI can branch on (never on message text). */
export class ApiError extends Error {
  constructor(
    public readonly code: ErrorCode | 'NETWORK_ERROR' | 'BAD_RESPONSE' | 'TIMEOUT',
    message: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>,
    public readonly requestId?: string,
    /** True when the failure may be transient: the caller can retry later with the SAME idempotency key. */
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface AuthSource {
  getAccessToken(): Promise<string | null>;
  /** Try to obtain a fresh token (e.g. refresh the session). Null when impossible. */
  refresh(): Promise<string | null>;
  /** Called when the API keeps rejecting our credentials. */
  onUnauthorized(): void;
  /** Called when the account's email address was never confirmed (the API answers 403 EMAIL_NOT_VERIFIED). */
  onEmailNotVerified?(): void;
}

export interface ApiClientOptions {
  baseUrl: string;
  auth: AuthSource;
  fetchImpl?: typeof fetch;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  timeoutMs?: number;
}

/** Per-request overrides. AI requests must not auto-retry provider failures (each attempt can take the full deadline). */
export interface RequestOptions {
  timeoutMs?: number;
  /** Error codes that are reported to the caller immediately instead of being retried automatically. */
  noRetryCodes?: readonly ErrorCode[];
}

export interface MutationSpec {
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /** Stable for the whole logical operation: retries MUST reuse the same key and body. */
  idempotencyKey: string;
}

export interface Replayable<T> {
  data: T;
  /** True when the server returned a stored result of an earlier identical request. */
  replayed: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createApiClient(options: ApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sleep = options.sleep ?? defaultSleep;
  const maxAttempts = options.maxAttempts ?? 5;
  const timeoutMs = options.timeoutMs ?? 15_000;

  /** One HTTP round trip. Throws ApiError (transport failures are retryable). */
  async function once(method: string, path: string, body: unknown, key: string | undefined, token: string | null, timeout: number): Promise<{ status: number; json: unknown; replayed: boolean; retryAfterMs?: number }> {
    const headers: Record<string, string> = {};
    if (token) headers['authorization'] = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (key) headers['idempotency-key'] = key;

    let response: Response;
    try {
      response = await fetchImpl(`${options.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      const timedOut = (error as { name?: string }).name === 'TimeoutError';
      throw new ApiError(timedOut ? 'TIMEOUT' : 'NETWORK_ERROR', timedOut ? 'The server took too long to answer.' : 'Cannot reach the server.', 0, undefined, undefined, true);
    }

    let json: unknown = undefined;
    const text = await response.text().catch(() => '');
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    const retryAfter = Number(response.headers.get('retry-after'));
    return {
      status: response.status,
      json,
      replayed: response.headers.get('idempotent-replayed') === 'true' || (typeof json === 'object' && json !== null && (json as { replayed?: unknown }).replayed === true),
      ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterMs: retryAfter * 1000 } : {}),
    };
  }

  function toError(status: number, json: unknown): ApiError {
    const parsed = errorEnvelopeSchema.safeParse(json);
    if (parsed.success) {
      const e = parsed.data.error;
      return new ApiError(e.code, e.message, status, e.details, e.requestId, ERROR_RETRY_POLICY[e.code] === 'same-key-backoff');
    }
    // Not our envelope (proxy error page, dev server hiccup): treat 5xx as transient, anything else as a bad response.
    return new ApiError(status >= 500 ? 'NETWORK_ERROR' : 'BAD_RESPONSE', `Unexpected response (HTTP ${status}).`, status, undefined, undefined, status >= 500);
  }

  /**
   * Request with transport-level resilience: transient failures are retried with exponential backoff and the same
   * Idempotency-Key (so a retried write can never apply twice); a 401 triggers one credential refresh.
   */
  async function request<T>(method: string, path: string, body: unknown, key: string | undefined, schema: Schema<T>, opts: RequestOptions = {}): Promise<Replayable<T>> {
    let refreshed = false;
    let lastError: ApiError | undefined;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let token = await options.auth.getAccessToken();
      let result;
      try {
        result = await once(method, path, body, key, token, opts.timeoutMs ?? timeoutMs);
      } catch (error) {
        lastError = error as ApiError;
        await sleep(backoff(attempt));
        continue;
      }

      if (result.status >= 200 && result.status < 300) {
        const parsed = schema.safeParse(result.json);
        if (!parsed.success) throw new ApiError('BAD_RESPONSE', 'The server answered in an unexpected format.', result.status);
        return { data: parsed.data, replayed: result.replayed };
      }

      let error = toError(result.status, result.json);
      if (error.retryable && error.code !== 'NETWORK_ERROR' && opts.noRetryCodes?.includes(error.code as ErrorCode)) {
        error = new ApiError(error.code, error.message, error.status, error.details, error.requestId, false);
      }
      if (error.code === 'EMAIL_NOT_VERIFIED') {
        options.auth.onEmailNotVerified?.();
        throw error;
      }
      if (error.code === 'UNAUTHENTICATED') {
        if (!refreshed) {
          refreshed = true;
          token = await options.auth.refresh();
          if (token) {
            attempt -= 1; // the refresh does not consume a retry
            continue;
          }
        }
        options.auth.onUnauthorized();
        throw error;
      }
      if (!error.retryable) throw error;
      lastError = error;
      await sleep(result.retryAfterMs ?? backoff(attempt));
    }
    throw lastError ?? new ApiError('NETWORK_ERROR', 'Cannot reach the server.', 0, undefined, undefined, true);
  }

  const backoff = (attempt: number) => Math.min(4_000, 300 * 2 ** attempt) + Math.floor(Math.random() * 150);

  return {
    conversation: (diagramId: string) =>
      request('GET', `/v1/diagrams/${diagramId}/conversation`, undefined, undefined, conversationResponseSchema).then((r) => r.data as ConversationResponse),
    /** The person's earlier chats about a diagram, and one of them opened. */
    conversations: (diagramId: string) =>
      request('GET', `/v1/diagrams/${diagramId}/conversations`, undefined, undefined, conversationListResponseSchema).then((r) => r.data as ConversationListResponse),
    openConversation: (diagramId: string, conversationId: string) =>
      request('GET', `/v1/diagrams/${diagramId}/conversations/${conversationId}`, undefined, undefined, conversationResponseSchema).then((r) => r.data as ConversationResponse),
    /** Read-only advice: nothing is mutated, so no idempotency key and a network retry is safe. */
    ask: (diagramId: string, question: string, conversationId?: string) =>
      request('POST', `/v1/diagrams/${diagramId}/ai/ask`, { question, ...(conversationId ? { conversationId } : {}) }, undefined, aiAskResponseSchema, {
        timeoutMs: 28_000,
        noRetryCodes: ['AI_TIMEOUT', 'AI_PROVIDER_ERROR', 'AI_UNAVAILABLE', 'RATE_LIMITED'],
      }).then((r) => r.data as AiAskResponse),
    /** Version history, newest first (view access is enough). */
    revisions: (diagramId: string, query: { before?: number; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.before) params.set('before', String(query.before));
      if (query.limit) params.set('limit', String(query.limit));
      const qs = params.toString();
      return request('GET', `/v1/diagrams/${diagramId}/revisions${qs ? `?${qs}` : ''}`, undefined, undefined, revisionListResponseSchema).then((r) => r.data as RevisionListResponse);
    },
    /** Bring-your-own-key. The key is sent once (PUT) and never comes back: only its last four characters. */
    aiKey: () => request('GET', '/v1/me/ai-key', undefined, undefined, aiKeyStatusSchema).then((r) => r.data as AiKeyStatus),
    saveAiKey: (apiKey: string) => request('PUT', '/v1/me/ai-key', { apiKey }, undefined, aiKeyStatusSchema, { timeoutMs: 20_000, noRetryCodes: ['RATE_LIMITED', 'SERVICE_UNAVAILABLE'] }).then((r) => r.data as AiKeyStatus),
    removeAiKey: () => request('DELETE', '/v1/me/ai-key', undefined, undefined, aiKeyStatusSchema).then((r) => r.data as AiKeyStatus),
    /** Read one of my assistant messages aloud (server-synthesized). The server only accepts a message id, never text. */
    speak: (diagramId: string, messageId: string) =>
      request('POST', `/v1/diagrams/${diagramId}/ai/speak`, { messageId }, undefined, speakResponseSchema, {
        timeoutMs: 20_000,
        noRetryCodes: ['AI_TIMEOUT', 'AI_PROVIDER_ERROR', 'AI_UNAVAILABLE', 'RATE_LIMITED'],
      }).then((r) => r.data as SpeakResponse),
    /** My profile picture (404 means none). Only the owner can read or change it. */
    avatar: () => request('GET', '/v1/me/avatar', undefined, undefined, avatarResponseSchema).then((r) => r.data as AvatarResponse),
    saveAvatar: (contentType: string, data: string) =>
      request('PUT', '/v1/me/avatar', { contentType, data }, undefined, avatarResponseSchema.pick({ updatedAt: true }), { noRetryCodes: ['RATE_LIMITED'] }).then((r) => r.data as { updatedAt: string }),
    removeAvatar: () => request('DELETE', '/v1/me/avatar', undefined, undefined, deleteAvatarResponseSchema).then((r) => r.data),
    me: () => request('GET', '/v1/me', undefined, undefined, meResponseSchema).then((r) => r.data as MeResponse),
    /** Start a team workspace (the caller becomes its owner). The caller owns the idempotency key. */
    createWorkspace: (name: string, idempotencyKey: string) =>
      request('POST', '/v1/workspaces', { name }, idempotencyKey, workspaceSummarySchema) as Promise<Replayable<WorkspaceSummary>>,
    /** Workspace settings and sharing. Owners manage; anyone signed in can look at a public workspace by its link. */
    workspace: (id: string) => request('GET', `/v1/workspaces/${id}`, undefined, undefined, workspaceDetailSchema).then((r) => r.data as WorkspaceDetail),
    updateWorkspace: (id: string, patch: UpdateWorkspaceRequest) => request('PATCH', `/v1/workspaces/${id}`, patch, undefined, workspaceDetailSchema).then((r) => r.data as WorkspaceDetail),
    deleteWorkspace: (id: string, confirmName: string) => request('DELETE', `/v1/workspaces/${id}`, { confirmName }, undefined, deletedResponseSchema).then((r) => r.data),
    addMember: (id: string, body: AddMemberRequest) => request('POST', `/v1/workspaces/${id}/members`, body, undefined, addMemberResponseSchema).then((r) => r.data),
    changeMemberRole: (id: string, userId: string, role: 'EDITOR' | 'VIEWER') => request('PATCH', `/v1/workspaces/${id}/members/${userId}`, { role }, undefined, updatedResponseSchema).then((r) => r.data),
    removeMember: (id: string, userId: string) => request('DELETE', `/v1/workspaces/${id}/members/${userId}`, undefined, undefined, removedResponseSchema).then((r) => r.data),
    removeInvite: (id: string, email: string) => request('POST', `/v1/workspaces/${id}/invites/remove`, { email }, undefined, removedResponseSchema).then((r) => r.data),
    /** Workspace -> project -> diagram. */
    projects: (workspaceId: string) => request('GET', `/v1/workspaces/${workspaceId}/projects`, undefined, undefined, projectListResponseSchema).then((r) => r.data.projects as ProjectSummary[]),
    createProject: (workspaceId: string, name: string, description?: string) =>
      request('POST', `/v1/workspaces/${workspaceId}/projects`, { name, ...(description ? { description } : {}) }, undefined, projectSummarySchema).then((r) => r.data as ProjectSummary),
    updateProject: (projectId: string, patch: { name?: string; description?: string | null; cover?: ProjectCover | null }) => request('PATCH', `/v1/projects/${projectId}`, patch, undefined, projectSummarySchema).then((r) => r.data as ProjectSummary),
    deleteProject: (projectId: string) => request('DELETE', `/v1/projects/${projectId}`, undefined, undefined, deletedResponseSchema).then((r) => r.data),
    projectDiagrams: (projectId: string) => request('GET', `/v1/projects/${projectId}/diagrams`, undefined, undefined, diagramCardsResponseSchema).then((r) => r.data.diagrams as DiagramCard[]),
    /** Requirements of a diagram: what it must do and how well. Kept apart from the drawing (no new version). */
    requirements: (diagramId: string) => request('GET', `/v1/diagrams/${diagramId}/requirements`, undefined, undefined, requirementListResponseSchema).then((r) => r.data.requirements as Requirement[]),
    createRequirement: (diagramId: string, body: CreateRequirementRequest) => request('POST', `/v1/diagrams/${diagramId}/requirements`, body, undefined, requirementSchema).then((r) => r.data as Requirement),
    updateRequirement: (id: string, patch: UpdateRequirementRequest) => request('PATCH', `/v1/requirements/${id}`, patch, undefined, requirementSchema).then((r) => r.data as Requirement),
    deleteRequirement: (id: string) => request('DELETE', `/v1/requirements/${id}`, undefined, undefined, deletedResponseSchema).then((r) => r.data),
    overview: () => request('GET', '/v1/overview', undefined, undefined, overviewSchema).then((r) => r.data as Overview),
    recentDiagrams: () => request('GET', '/v1/diagrams-recent', undefined, undefined, diagramCardsResponseSchema).then((r) => r.data.diagrams as DiagramCard[]),
    setDiagramIcon: (diagramId: string, icon: string | null) => request('POST', `/v1/diagrams/${diagramId}/icon`, { icon }, undefined, updatedResponseSchema).then((r) => r.data),
    moveDiagram: (diagramId: string, projectId: string) => request('POST', `/v1/diagrams/${diagramId}/move`, { projectId }, undefined, updatedResponseSchema).then((r) => r.data),
    listDiagrams: (workspaceId: string) =>
      request('GET', `/v1/workspaces/${workspaceId}/diagrams`, undefined, undefined, diagramListResponseSchema).then((r) => r.data as DiagramListResponse),
    loadDiagram: (diagramId: string) => request('GET', `/v1/diagrams/${diagramId}`, undefined, undefined, diagramDetailSchema).then((r) => r.data as DiagramDetail),
    /** Durable writes. The caller owns the idempotency key and the body so a retry (here or later) is byte-identical. */
    createDiagram: (workspaceId: string, name: string, idempotencyKey: string, projectId?: string) =>
      request('POST', `/v1/workspaces/${workspaceId}/diagrams`, { name, ...(projectId ? { projectId } : {}) }, idempotencyKey, diagramDetailSchema) as Promise<Replayable<DiagramDetail>>,
    mutate: {
      command: (spec: MutationSpec) => request(spec.method, spec.path, spec.body, spec.idempotencyKey, commandResponseSchema) as Promise<Replayable<CommandResponse>>,
      detail: (spec: MutationSpec) => request(spec.method, spec.path, spec.body, spec.idempotencyKey, diagramDetailSchema) as Promise<Replayable<DiagramDetail>>,
      /** Typed command. 28 s budget (the server's deadline is 15 s); provider failures surface at once for the user to decide. */
      ai: (spec: MutationSpec) =>
        request(spec.method, spec.path, spec.body, spec.idempotencyKey, aiCommandResponseSchema, {
          timeoutMs: 28_000,
          noRetryCodes: ['AI_TIMEOUT', 'AI_PROVIDER_ERROR', 'AI_UNAVAILABLE', 'RATE_LIMITED'],
        }) as Promise<Replayable<AiCommandResponse>>,
      deleted: (spec: MutationSpec) => request(spec.method, spec.path, spec.body, spec.idempotencyKey, deleteDiagramResponseSchema) as Promise<Replayable<DeleteDiagramResponse>>,
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
