import { COMPOSE_FILE, K8S_FILE, MANIFEST, serviceDirOf } from './repo-evidence.ts';
/**
 * Reads the parts of a public GitHub repository that say how the system is built: its file list and a few small files (dependency lists,
 * Docker and Compose files, infrastructure files, the README). Nothing else is read and nothing is written to GitHub.
 *
 * Only api.github.com and raw.githubusercontent.com are ever called, and the owner and repository names are validated first, so a request
 * cannot be pointed anywhere else. The optional server token (never sent to the browser) only raises GitHub's rate limit.
 */
export interface RepoRef {
  owner: string;
  repo: string;
}

export interface RepoSnapshot extends RepoRef {
  branch: string;
  description: string | null;
  language: string | null;
  /** Every file path in the repository (as far as GitHub lists them). */
  paths: string[];
  /** The contents of the files worth reading, by path. */
  files: Record<string, string>;
  truncated: boolean;
}

export type RepoErrorKind = 'not_found' | 'rate_limited' | 'unavailable' | 'too_large';
export class RepoError extends Error {
  constructor(
    public readonly kind: RepoErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'RepoError';
  }
}

export type RepoReader = (ref: RepoRef) => Promise<RepoSnapshot>;

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9_])?$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** A repository named in a request: a github.com link, or "github owner/repo". */
export function parseRepoRef(text: string): RepoRef | null {
  const link = /github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})/i.exec(text);
  const short = link ? null : /\bgithub\s+(?:repo(?:sitory)?\s+)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\b/i.exec(text);
  const m = link ?? short;
  if (!m) return null;
  const owner = m[1]!;
  const repo = m[2]!.replace(/\.git$/i, '').replace(/[.,;:!?)]+$/, '');
  return OWNER.test(owner) && NAME.test(repo) ? { owner, repo } : null;
}

const EXCLUDED = /(?:^|\/)(?:node_modules|vendor|dist|build|\.git|\.devcontainer|\.github|test|tests|spec|e2e|integration-tests|fixtures?|examples?|docs?|extras?|samples?|contrib|hack|deprecated|legacy|archive|autoscaling)\//i;
const ROOT_FILES = new Set(['dockerfile', 'serverless.yml', 'serverless.yaml', 'template.yaml', 'template.yml']);
const MAX_FILES = 60;
const MAX_FILE_BYTES = 120_000;
const MAX_K8S_BYTES = 60_000;
const CAPS = { rootAndCompose: 16, serviceManifests: 24, kubernetes: 25, terraform: 5, otherManifests: 6 } as const;

/**
 * Which files to read: the ones that say how the system is wired. Compose files and the manifests nearest the root first, then each
 * service's own manifest (what that service depends on), then Kubernetes manifests (who calls whom), then Terraform. Never large files.
 */
export function chooseFiles(entries: ReadonlyArray<{ path: string; size?: number }>): string[] {
  const depth = (p: string) => p.split('/').length;
  const base = (p: string) => p.split('/').pop()!.toLowerCase();
  const order = (a: string, b: string) => depth(a) - depth(b) || a.localeCompare(b);
  const usable = entries.filter((e) => !EXCLUDED.test(e.path));
  const within = (limit: number) => usable.filter((e) => (e.size ?? 0) <= limit);

  const compose = within(MAX_FILE_BYTES).filter((e) => COMPOSE_FILE.test(e.path) && depth(e.path) <= 4).map((e) => e.path);
  const root = within(MAX_FILE_BYTES).filter((e) => depth(e.path) <= 2 && (MANIFEST.test(e.path) || ROOT_FILES.has(base(e.path)))).map((e) => e.path);
  const perService = within(MAX_FILE_BYTES).filter((e) => MANIFEST.test(e.path) && serviceDirOf(e.path) !== null && depth(e.path) > 2).map((e) => e.path);
  const k8s = within(MAX_K8S_BYTES).filter((e) => K8S_FILE.test(e.path) && !COMPOSE_FILE.test(e.path)).map((e) => e.path);
  const tf = within(MAX_FILE_BYTES).filter((e) => e.path.toLowerCase().endsWith('.tf')).map((e) => e.path);
  const other = within(MAX_FILE_BYTES).filter((e) => MANIFEST.test(e.path) && depth(e.path) > 2 && serviceDirOf(e.path) === null && depth(e.path) <= 3).map((e) => e.path);

  const chosen = [
    ...[...new Set([...root, ...compose])].sort(order).slice(0, CAPS.rootAndCompose),
    ...perService.sort(order).slice(0, CAPS.serviceManifests),
    ...k8s.sort(order).slice(0, CAPS.kubernetes),
    ...tf.sort(order).slice(0, CAPS.terraform),
    ...other.sort(order).slice(0, CAPS.otherManifests),
  ];
  return [...new Set(chosen)].slice(0, MAX_FILES);
}

export interface RepoReaderOptions {
  /** Raises GitHub's rate limit. Server-side only. */
  token?: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function createRepoReader(options: RepoReaderOptions = {}): RepoReader {
  const doFetch = options.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const timeoutMs = options.timeoutMs ?? 10_000;
  const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'user-agent': 'tinker-repo-reader', 'x-github-api-version': '2022-11-28' };
  if (options.token) headers['authorization'] = `Bearer ${options.token}`;

  const get = async (url: string, accept?: string): Promise<Response> => {
    try {
      return await doFetch(url, { headers: accept ? { ...headers, accept } : headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new RepoError('unavailable', 'I could not reach GitHub just now. Try again in a moment.');
    }
  };
  const check = (res: Response) => {
    if (res.status === 404) throw new RepoError('not_found', 'I could not find that repository. It may be private (I can only read public ones for now) or the name may be wrong.');
    if (res.status === 403 || res.status === 429) throw new RepoError('rate_limited', 'GitHub is limiting requests right now. Try again in a few minutes.');
    if (!res.ok) throw new RepoError('unavailable', 'GitHub could not give me that repository just now.');
  };

  return async ({ owner, repo }) => {
    const info = await get(`https://api.github.com/repos/${owner}/${repo}`);
    check(info);
    const meta = (await info.json()) as { default_branch?: string; description?: string | null; language?: string | null; size?: number; owner?: { login?: string }; name?: string };
    const branch = meta.default_branch && /^[A-Za-z0-9._/-]{1,100}$/.test(meta.default_branch) ? meta.default_branch : 'main';
    if ((meta.size ?? 0) > 2_000_000) throw new RepoError('too_large', 'That repository is very large; point me at a smaller one or one service of it.');

    const treeRes = await get(`https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    check(treeRes);
    const tree = (await treeRes.json()) as { tree?: Array<{ path: string; type: string; size?: number }>; truncated?: boolean };
    const blobs = (tree.tree ?? []).filter((t) => t.type === 'blob');
    const chosen = chooseFiles(blobs);

    const files: Record<string, string> = {};
    let next = 0;
    const worker = async () => {
      while (next < chosen.length) {
        const path = chosen[next++]!;
        const res = await get(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${path.split('/').map(encodeURIComponent).join('/')}`, 'text/plain');
        if (res.ok) files[path] = (await res.text()).slice(0, MAX_FILE_BYTES);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return {
      owner,
      repo,
      branch,
      description: meta.description ?? null,
      language: meta.language ?? null,
      paths: blobs.map((b) => b.path),
      files,
      truncated: tree.truncated === true,
    };
  };
}
