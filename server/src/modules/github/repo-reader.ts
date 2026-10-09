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

const WANTED = new Set([
  'package.json', 'requirements.txt', 'pyproject.toml', 'pipfile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'go.mod', 'gemfile', 'composer.json', 'cargo.toml',
  'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'dockerfile', 'serverless.yml', 'serverless.yaml', 'template.yaml', 'template.yml', 'readme.md',
]);
const MAX_FILES = 18;
const MAX_FILE_BYTES = 120_000;
const MAX_TF = 5;

/** Which files to read: the closest to the root first, at most a handful, never large ones. */
export function chooseFiles(entries: ReadonlyArray<{ path: string; size?: number }>): string[] {
  const depth = (p: string) => p.split('/').length;
  const small = entries.filter((e) => (e.size ?? 0) <= MAX_FILE_BYTES);
  const base = (p: string) => p.split('/').pop()!.toLowerCase();
  const named = small.filter((e) => WANTED.has(base(e.path)) && !/(?:^|\/)(?:node_modules|vendor|dist|build|\.git|\.devcontainer|\.github|test|tests|spec|e2e|integration-tests|fixtures?|examples?|docs?)\//i.test(e.path));
  const tf = small.filter((e) => e.path.toLowerCase().endsWith('.tf') && !/(?:^|\/)(?:node_modules|\.terraform|examples?|test)\//i.test(e.path)).slice(0, MAX_TF);
  return [...named, ...tf]
    .sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path))
    .slice(0, MAX_FILES)
    .map((e) => e.path);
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
    await Promise.all(
      chosen.map(async (path) => {
        const res = await get(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${path.split('/').map(encodeURIComponent).join('/')}`, 'text/plain');
        if (res.ok) files[path] = (await res.text()).slice(0, MAX_FILE_BYTES);
      }),
    );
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
