/**
 * Reading how a system is actually wired from the files that say so, instead of guessing from what its parts are. Everything here is
 * evidence a person could point to: a Compose `depends_on`, an environment variable that holds another service's address, a Kubernetes
 * manifest, the dependencies in a service's own manifest. Indentation-based readers (no YAML library) that only trust the shapes they know.
 */

export interface ComposeService {
  name: string;
  image: string | null;
  build: boolean;
  dependsOn: string[];
  /** KEY -> value of its environment (a list `- KEY=value` or a map `KEY: value`). */
  environment: Record<string, string>;
  links: string[];
}

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '');

/** Every service of a Docker Compose file with the parts that say who talks to whom. */
export function parseCompose(text: string): ComposeService[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^services\s*:\s*$/.test(l));
  if (start < 0) return [];
  const out: ComposeService[] = [];
  let current: ComposeService | null = null;
  let key: string | null = null; // the property of the current service whose children are being read
  for (const raw of lines.slice(start + 1)) {
    if (/^\S/.test(raw) && !/^\s*#/.test(raw)) break; // next top-level key (volumes, networks...)
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim()) continue;
    const svc = /^ {2}([A-Za-z0-9_.-]+)\s*:\s*$/.exec(line);
    if (svc) {
      current = { name: svc[1]!, image: null, build: false, dependsOn: [], environment: {}, links: [] };
      out.push(current);
      key = null;
      continue;
    }
    if (!current) continue;
    const prop = /^ {4}([A-Za-z_]+)\s*:\s*(.*)$/.exec(line);
    if (prop) {
      key = prop[1]!;
      const value = prop[2]!.trim();
      if (key === 'image') current.image = unquote(value).toLowerCase();
      else if (key === 'build') current.build = true;
      else if (value.startsWith('[') && (key === 'depends_on' || key === 'links')) {
        for (const item of value.slice(1, -1).split(',')) (key === 'depends_on' ? current.dependsOn : current.links).push(unquote(item).split(':')[0]!);
      }
      continue;
    }
    const indent = /^( *)/.exec(line)![1]!.length;
    if (!key || indent < 6) continue;
    const body = line.trim();
    if (key === 'depends_on' || key === 'links') {
      const item = /^- +(.+)$/.exec(body);
      const mapKey = /^([A-Za-z0-9_.-]+)\s*:/.exec(body);
      const name = item ? unquote(item[1]!).split(':')[0]! : indent === 6 && mapKey ? mapKey[1]! : null;
      if (name) (key === 'depends_on' ? current.dependsOn : current.links).push(name);
    } else if (key === 'environment') {
      const listed = /^- +([A-Za-z0-9_.]+)\s*=\s*(.*)$/.exec(body);
      const mapped = /^([A-Za-z0-9_.]+)\s*:\s*(.*)$/.exec(body);
      const kv = listed ?? mapped;
      if (kv) current.environment[kv[1]!] = unquote(kv[2]!);
    }
  }
  return out;
}

export interface K8sWorkload {
  /** The manifest file it is defined in. */
  path: string;
  kind: string;
  name: string;
  images: string[];
  env: Array<{ key: string; value: string }>;
}
export interface K8sResources {
  workloads: K8sWorkload[];
  /** Service name -> the app label its selector points at. */
  services: Map<string, string | null>;
}

const WORKLOAD_KINDS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Pod']);

/** The workloads and Services in Kubernetes manifests. */
export function parseK8s(files: ReadonlyArray<{ path: string; text: string }>): K8sResources {
  const workloads: K8sWorkload[] = [];
  const services = new Map<string, string | null>();
  for (const { path, text } of files) {
    for (const doc of text.split(/^---\s*$/m)) {
      const kind = /^kind:\s*([A-Za-z]+)/m.exec(doc)?.[1];
      if (!kind) continue;
      const name = /^metadata:\s*\n(?:[ ]+.*\n)*?[ ]{2}name:\s*["']?([A-Za-z0-9][A-Za-z0-9_.-]*)/m.exec(doc)?.[1];
      if (!name) continue;
      if (kind === 'Service') {
        services.set(name, /selector:\s*\n\s+(?:app|app\.kubernetes\.io\/name):\s*["']?([A-Za-z0-9_.-]+)/.exec(doc)?.[1] ?? null);
      } else if (WORKLOAD_KINDS.has(kind)) {
        const images = [...doc.matchAll(/image:\s*["']?([^\s"']+)/g)].map((m) => m[1]!.toLowerCase());
        const env = [...doc.matchAll(/-\s*name:\s*["']?([A-Za-z0-9_.]+)["']?\s*\n\s+value:\s*["']?([^\n"']+)/g)].map((m) => ({ key: m[1]!, value: m[2]!.trim() }));
        workloads.push({ path, kind, name, images, env });
      }
    }
  }
  return { workloads, services };
}

/** Host names an address-like value points at: `http://payments:8080/x`, `redis-cart:6379`, `postgres://db/app`, or a bare host. */
export function hostsIn(value: string): string[] {
  const hosts = new Set<string>();
  for (const m of value.matchAll(/(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@\s/]+@)?([a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*)(?::\d+)?/gi)) hosts.add(m[1]!.toLowerCase());
  return [...hosts];
}

/** The service dir a manifest belongs to (`services/payments/package.json` -> `payments`), or null for a manifest elsewhere. */
export function serviceDirOf(path: string): string | null {
  const m = /^(?:apps|services|cmd|src|microservices|backend|servers?|packages)\/([A-Za-z0-9_.-]+)\//i.exec(path) ?? /^([A-Za-z0-9_.-]+)\/(?:pom\.xml|build\.gradle(?:\.kts)?|package\.json|go\.mod|requirements\.txt|pyproject\.toml)$/i.exec(path);
  return m ? m[1]! : null;
}

/** Dependency manifests, and the files that describe how a system is deployed. */
export const MANIFEST = /(?:package\.json|requirements\.txt|pyproject\.toml|pipfile|pom\.xml|build\.gradle(?:\.kts)?|go\.mod|gemfile|composer\.json|cargo\.toml)$/i;
export const COMPOSE_FILE = /(?:docker-)?compose\.ya?ml$/i;
export const K8S_FILE = /(?:^|\/)(?:k8s|kubernetes|kubernetes-manifests|manifests?|deploy(?:ment)?s?|helm|charts?|infra|infrastructure)\/.*\.ya?ml$|(?:kubernetes|k8s|manifests?)[^/]*\.ya?ml$/i;

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
