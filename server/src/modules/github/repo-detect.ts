import type { NodeKind } from '@tinker/shared';
import { COMPOSE_FILE, K8S_FILE, MANIFEST, hostsIn, parseCompose, parseK8s, serviceDirOf, slug } from './repo-evidence.ts';
import type { RepoSnapshot } from './repo-reader.ts';

/**
 * From what a repository contains to the components of its system. Pure and deterministic: dependency names, Docker Compose services,
 * infrastructure files and folder layout are matched against a table. This is a reading of evidence, not a guess about code: every
 * component says what it was found in, and the person is asked to confirm before anything is drawn.
 */
export interface DetectedComponent {
  key: string;
  name: string;
  kind: NodeKind;
  technology?: string;
  /** Where it was found, for the explanation. */
  evidence: string;
}

interface Rule {
  /** Matched against dependency files, Compose images and infrastructure files (lower case). */
  re: RegExp;
  comp: Omit<DetectedComponent, 'evidence'>;
}

const DATA_RULES: Rule[] = [
  { re: /\b(?:pg|postgres(?:ql)?|psycopg2?|asyncpg|node-postgres|pgx|lib\/pq|aws_db_instance|aws_rds)\b/, comp: { key: 'postgres', name: 'PostgreSQL Database', kind: 'DATABASE', technology: 'PostgreSQL' } },
  { re: /\b(?:mysql2?|mysqlclient|pymysql|mariadb|go-sql-driver\/mysql)\b/, comp: { key: 'mysql', name: 'MySQL Database', kind: 'DATABASE', technology: 'MySQL' } },
  { re: /\b(?:mongodb|mongoose|pymongo|motor|mongo-driver|mongo)\b/, comp: { key: 'mongo', name: 'MongoDB Database', kind: 'DATABASE', technology: 'MongoDB' } },
  { re: /\b(?:client-dynamodb|lib-dynamodb|dynamodb|boto3.*dynamo|aws_dynamodb_table)\b/, comp: { key: 'dynamo', name: 'DynamoDB Table', kind: 'DATABASE', technology: 'DynamoDB' } },
  { re: /\b(?:elasticsearch|opensearch|@elastic\/elasticsearch|aws_elasticsearch_domain|aws_opensearch_domain)\b/, comp: { key: 'search', name: 'Search Index', kind: 'DATABASE', technology: 'OpenSearch' } },
  { re: /\b(?:redis|ioredis|aioredis|redis-py|go-redis|aws_elasticache)\b/, comp: { key: 'redis', name: 'Redis Cache', kind: 'CACHE', technology: 'Redis' } },
  { re: /\b(?:memcached|pymemcache)\b/, comp: { key: 'memcached', name: 'Memcached Cache', kind: 'CACHE', technology: 'Memcached' } },
  { re: /\b(?:kafkajs|kafka-python|confluent-kafka|sarama|spring-kafka|kafka)\b/, comp: { key: 'kafka', name: 'Kafka', kind: 'QUEUE', technology: 'Kafka' } },
  { re: /\b(?:amqplib|pika|rabbitmq|spring-amqp|celery)\b/, comp: { key: 'rabbit', name: 'RabbitMQ', kind: 'QUEUE', technology: 'RabbitMQ' } },
  { re: /\b(?:client-sqs|boto3.*sqs|aws_sqs_queue|\bsqs\b)\b/, comp: { key: 'sqs', name: 'SQS Queue', kind: 'QUEUE', technology: 'Amazon SQS' } },
  { re: /\b(?:client-s3|aws_s3_bucket|minio|boto3.*s3)\b/, comp: { key: 's3', name: 'File Storage', kind: 'STORAGE', technology: 'Amazon S3' } },
];

const EXTERNAL_RULES: Rule[] = [
  { re: /\bstripe\b/, comp: { key: 'stripe', name: 'Stripe', kind: 'EXTERNAL', technology: 'Stripe' } },
  { re: /\b(?:twilio)\b/, comp: { key: 'twilio', name: 'Twilio', kind: 'EXTERNAL', technology: 'Twilio' } },
  { re: /\b(?:sendgrid|mailgun|postmark|nodemailer)\b/, comp: { key: 'email', name: 'Email Provider', kind: 'EXTERNAL', technology: 'Email' } },
  { re: /\b(?:openai|anthropic|@google\/genai|google-generativeai)\b/, comp: { key: 'llm', name: 'AI Model API', kind: 'EXTERNAL', technology: 'AI model' } },
  { re: /\b(?:client-cognito|amazon-cognito|aws_cognito|firebase-admin|clerk|supabase)\b|@auth0\/|auth0\.com|"auth0"/, comp: { key: 'auth', name: 'Sign-in Provider', kind: 'SERVICE', technology: 'Auth provider' } },
  { re: /\b(?:sentry|datadog|newrelic|prometheus|client-cloudwatch|opentelemetry)\b/, comp: { key: 'monitor', name: 'Monitoring', kind: 'SERVICE', technology: 'Monitoring' } },
];

/** Sign-in: a managed provider, or a library the app uses itself. Either way the system has a sign-in part. */
const AUTH_RULES: Rule[] = [
  { re: /\b(?:client-cognito|amazon-cognito|aws_cognito|firebase-admin|firebase\/auth|clerk|keycloak|okta|supabase\/auth-helpers|supabase-js)\b|@clerk\/|@auth0\/|auth0\.com|"auth0"/, comp: { key: 'auth', name: 'Sign-in Provider', kind: 'SERVICE', technology: 'Auth provider' } },
  { re: /\b(?:next-auth|@auth\/core|passport|jsonwebtoken|jose|devise|omniauth|django\.contrib\.auth|django-allauth|flask-login|flask-jwt|spring-security|spring-boot-starter-oauth2|authlib|python-jose|lucia|better-auth)\b/, comp: { key: 'auth', name: 'Authentication', kind: 'SERVICE', technology: 'Auth library' } },
];

/** Background jobs: a library that means a queue of jobs and a worker that runs them. */
const JOB_RE = /\b(?:sidekiq|resque|delayed_job|good_job|celery|rq|dramatiq|huey|bullmq|bull|bee-queue|agenda|hangfire|quartz|asynq|machinery)\b/;

/** Cloud resources named in Terraform, Serverless and SAM files. */
const INFRA_FILE_RULES: Rule[] = [
  { re: /aws_cloudfront_distribution|AWS::CloudFront::Distribution/i, comp: { key: 'cdn', name: 'CDN', kind: 'GATEWAY', technology: 'Amazon CloudFront' } },
  { re: /aws_route53_|AWS::Route53::/i, comp: { key: 'dns', name: 'DNS', kind: 'GATEWAY', technology: 'Amazon Route 53' } },
  { re: /aws_wafv2_|aws_waf_|AWS::WAFv2::/i, comp: { key: 'waf', name: 'Firewall', kind: 'GATEWAY', technology: 'AWS WAF' } },
  { re: /aws_lb\b|aws_alb\b|aws_elb\b|AWS::ElasticLoadBalancing(?:V2)?::/i, comp: { key: 'lb', name: 'Load Balancer', kind: 'GATEWAY', technology: 'Elastic Load Balancing' } },
  { re: /aws_api_gateway_|aws_apigatewayv2_|AWS::ApiGateway|AWS::Serverless::Api|AWS::Serverless::HttpApi|httpApi/i, comp: { key: 'gateway', name: 'API Gateway', kind: 'GATEWAY', technology: 'Amazon API Gateway' } },
  { re: /aws_lambda_function|AWS::Lambda::Function|AWS::Serverless::Function|^functions:/im, comp: { key: 'fn', name: 'Lambda Functions', kind: 'SERVICE', technology: 'AWS Lambda' } },
  { re: /aws_sns_topic|AWS::SNS::Topic/i, comp: { key: 'sns', name: 'SNS Topic', kind: 'QUEUE', technology: 'Amazon SNS' } },
  { re: /aws_kinesis_stream|AWS::Kinesis::Stream/i, comp: { key: 'kinesis', name: 'Kinesis Stream', kind: 'QUEUE', technology: 'Amazon Kinesis' } },
  { re: /aws_cloudwatch_|AWS::CloudWatch::/i, comp: { key: 'monitor', name: 'Monitoring', kind: 'SERVICE', technology: 'Amazon CloudWatch' } },
  { re: /aws_secretsmanager_|AWS::SecretsManager::/i, comp: { key: 'secrets', name: 'Secrets Manager', kind: 'SERVICE', technology: 'AWS Secrets Manager' } },
];

const BACKEND_RULES: Array<{ re: RegExp; tech: string }> = [
  { re: /"(?:express|fastify|koa|hono|@nestjs\/core|@hapi\/hapi|restify)"/, tech: 'Node.js' },
  { re: /\b(?:django|flask|fastapi|tornado|aiohttp|starlette)\b/, tech: 'Python' },
  { re: /\bspring-boot\b|org\.springframework/, tech: 'Spring Boot' },
  { re: /github\.com\/(?:gin-gonic\/gin|labstack\/echo|gofiber\/fiber|gorilla\/mux)/, tech: 'Go' },
  { re: /\b(?:rails|sinatra)\b/, tech: 'Ruby' },
  { re: /\b(?:laravel\/framework|symfony)\b/, tech: 'PHP' },
];
const FRONTEND = /"(?:react|react-dom|vue|svelte|@angular\/core|solid-js|preact)"/;
const NEXT = /"(?:next|nuxt|@remix-run\/node|astro)"/;

const INFRA_IMAGES: Array<{ re: RegExp; comp: Omit<DetectedComponent, 'evidence'> }> = [
  { re: /postgres|timescale|pgvector/, comp: DATA_RULES[0]!.comp },
  { re: /mysql|mariadb/, comp: DATA_RULES[1]!.comp },
  { re: /mongo/, comp: DATA_RULES[2]!.comp },
  { re: /opensearch|elasticsearch/, comp: DATA_RULES[4]!.comp },
  { re: /redis|valkey/, comp: DATA_RULES[5]!.comp },
  { re: /memcached/, comp: DATA_RULES[6]!.comp },
  { re: /kafka|redpanda/, comp: DATA_RULES[7]!.comp },
  { re: /rabbitmq/, comp: DATA_RULES[8]!.comp },
  { re: /minio|localstack/, comp: DATA_RULES[10]!.comp },
  { re: /nginx|traefik|haproxy|envoy|caddy/, comp: { key: 'lb', name: 'Load Balancer', kind: 'GATEWAY', technology: 'Load balancer' } },
];

const title = (s: string) => s.replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
const WEBISH = /^(?:web|client|frontend|front-end|ui|site|www|dashboard|portal|webapp)$/i;
/** Folders and Compose services that are tooling, not a part of the running system. */
const NOT_A_SERVICE = /^(?:shared|common|utils?|lib|libs|types|config|docs?|eslint.*|.*-?plugins?|.*-?cli|.*-?sdk|.*test.*|.*mock.*|.*fixtures?|.*e2e.*|deps|telemetry|scripts?|tools?|examples?|samples?|seed|migrations?|codegen|.*-types|tsconfig.*|prettier.*|docker|dockerfiles?|build|deploy|ops|infra|k8s|kubernetes|helm|charts?|terraform|ci|hack|contrib|load.?gen\w*|loadtest|bench\w*)$/i;
/** Compose services that are observability tools. */
const MONITORING_SERVICE = /prometheus|grafana|jaeger|zipkin|tracing|kibana|logstash|loki|alertmanager|cadvisor|otel|telemetry/i;
/** Processes that run background jobs. */
const WORKERISH = /sidekiq|celery|consumer|scheduler|cron|jobs?$|worker|resque|queue/i;
const serviceName = (raw: string) => {
  const split = raw.replace(/([a-z])(service|server|worker|api)$/i, '$1 $2'); // checkoutservice -> checkout service
  if (WORKERISH.test(split)) return /worker/i.test(split) ? title(split) : `${title(split)} Worker`;
  return /service|api|worker|server/i.test(split) ? title(split) : `${title(split)} Service`;
};

/** Service names and images from a Docker Compose file. */
export function composeServices(text: string): Array<{ name: string; image: string | null; build: boolean }> {
  return parseCompose(text).map((s) => ({ name: s.name, image: s.image, build: s.build }));
}

/** A connection the repository itself shows. `evidence` names the file and what in it says so. */
export interface DetectedEdge {
  from: string;
  to: string;
  evidence: string;
}

export interface Detection {
  components: DetectedComponent[];
  /** Only connections with evidence in the files. Nothing is inferred from what the components are. */
  edges: DetectedEdge[];
  /** Components no file shows a connection for, with the reason, so the person knows what was left out and why. */
  unconnected: string[];
  /** Containers given the addresses of several services at once by a shared ConfigMap: what they can reach, not what they call. Never drawn. */
  reachable: Array<{ from: string; count: number; config: string }>;
  /** What was read, for the reply. */
  readFiles: string[];
}

export function detectSystem(snap: RepoSnapshot): Detection {
  const found = new Map<string, DetectedComponent>();
  const add = (c: Omit<DetectedComponent, 'evidence'>, evidence: string) => {
    if (!found.has(c.key) && ![...found.values()].some((f) => f.name === c.name)) found.set(c.key, { ...c, evidence });
  };
  const edges = new Map<string, DetectedEdge>();
  const reachable: Detection['reachable'] = [];
  const connect = (from: string | undefined, to: string | undefined, evidence: string) => {
    if (!from || !to || from === to || !found.has(from) || !found.has(to)) return;
    const key = `${from}|${to}`;
    if (!edges.has(key)) edges.set(key, { from, to, evidence });
  };

  const files = Object.entries(snap.files);
  const RULES = [...DATA_RULES, ...EXTERNAL_RULES.filter((r) => r.comp.key !== 'auth'), ...AUTH_RULES];
  /** Does this manifest belong to something that runs on a server (so it is a service, not a browser)? */
  const serverSide = (text: string) => {
    const lower = text.toLowerCase();
    return NEXT.test(lower) || BACKEND_RULES.some((b) => b.re.test(lower)) || RULES.some((r) => r.re.test(lower));
  };
  // The root manifest of a monorepo (npm workspaces) lists tooling for the whole repository, not what one service uses.
  // Manifests of tooling (load generators, tests, scripts) say nothing about the system either.
  const manifests = files.filter(([p, t]) => MANIFEST.test(p) && !(p.split('/').length === 1 && /"workspaces"\s*:/.test(t)) && !(serviceDirOf(p) !== null && NOT_A_SERVICE.test(serviceDirOf(p)!)));
  const infra = files.filter(([p]) => /\.tf$|serverless\.ya?ml$|template\.ya?ml$/i.test(p));
  const compose = files.filter(([p]) => COMPOSE_FILE.test(p));
  const k8s = files.filter(([p]) => K8S_FILE.test(p) && !COMPOSE_FILE.test(p));

  /** The infrastructure an image is (a database, a cache, a queue), or one a service is named as ("accounts-db"). */
  const componentOfImage = (image: string | null) => (image ? INFRA_IMAGES.find((i) => i.re.test(image))?.comp : undefined);
  const DB_NAME = /(?:^|[-_])(?:db|database)$/i;
  const infraOf = (name: string, images: readonly (string | null)[]): Omit<DetectedComponent, 'evidence'> | undefined => {
    const byImage = images.map(componentOfImage).find((c) => !!c);
    if (byImage) return byImage;
    if (!DB_NAME.test(name)) return undefined;
    const hint = `${name} ${images.join(' ')}`.toLowerCase();
    const known = DATA_RULES.find((r) => r.comp.kind === 'DATABASE' && r.re.test(hint));
    return known ? known.comp : { key: 'db', name: 'Database', kind: 'DATABASE' };
  };
  // Every database, cache or queue a Compose file or Kubernetes manifest runs is its own component (two PostgreSQL databases are two components).
  const infraInstances = new Map<string, Array<{ name: string; evidence: string; comp: Omit<DetectedComponent, 'evidence'> }>>();
  const registerInfra = (comp: Omit<DetectedComponent, 'evidence'>, workload: string, evidence: string): string => {
    const list = infraInstances.get(comp.key) ?? [];
    if (!list.some((i) => i.name === workload)) list.push({ name: workload, evidence, comp });
    infraInstances.set(comp.key, list);
    return `${comp.key}:${slug(workload)}`;
  };
  /** The component a dependency stands for: the one instance the repository runs, nothing when several could be meant. */
  const targetOfDependency = (key: string): string | undefined => {
    const list = infraInstances.get(key);
    if (!list) return key;
    return list.length === 1 ? `${key}:${slug(list[0]!.name)}` : undefined;
  };

  // 1. Services and infrastructure from Compose, remembering which component each Compose service is.
  const composeKey = new Map<string, string>(); // compose service name -> component key
  const composeParsed: Array<{ path: string; services: ReturnType<typeof parseCompose> }> = [];
  for (const [path, text] of compose) {
    const services = parseCompose(text);
    composeParsed.push({ path, services });
    for (const s of services) {
      const infraHit = infraOf(s.name, [s.image]);
      if (infraHit) {
        composeKey.set(s.name, registerInfra(infraHit, s.name, `found in ${path}: service ${s.name}${s.image ? ` runs ${s.image}` : ''}`));
      } else if (MONITORING_SERVICE.test(s.name) || (s.image && MONITORING_SERVICE.test(s.image))) {
        add({ key: 'monitor', name: 'Monitoring', kind: 'SERVICE', technology: 'Monitoring' }, `found in ${path}: service ${s.name}`);
        composeKey.set(s.name, 'monitor');
      } else if ((s.build || s.image) && !NOT_A_SERVICE.test(s.name)) {
        const gateway = /gateway/i.test(s.name);
        const key = `svc:${slug(s.name)}`;
        add({ key, name: gateway ? 'API Gateway' : serviceName(s.name), kind: gateway ? 'GATEWAY' : 'SERVICE', ...(gateway ? { technology: 'API gateway' } : {}) }, `found in ${path}: service ${s.name}`);
        composeKey.set(s.name, key);
      }
    }
  }

  // 2. Workloads from Kubernetes manifests.
  const k8sParsed = parseK8s(k8s.map(([path, text]) => ({ path, text })));
  const k8sKey = new Map<string, string>(); // workload name -> component key
  for (const w of k8sParsed.workloads) {
    const infraHit = infraOf(w.name, w.images);
    if (infraHit) {
      k8sKey.set(w.name, registerInfra(infraHit, w.name, `found in ${w.path}: ${w.kind} ${w.name}${w.images[0] ? ` runs ${w.images[0]}` : ''}`));
    } else if (MONITORING_SERVICE.test(w.name)) {
      add({ key: 'monitor', name: 'Monitoring', kind: 'SERVICE', technology: 'Monitoring' }, `found in ${w.path}: ${w.kind} ${w.name}`);
      k8sKey.set(w.name, 'monitor');
    } else if (!NOT_A_SERVICE.test(w.name) && w.kind !== 'Job' && w.kind !== 'CronJob') {
      const key = `svc:${slug(w.name)}`;
      add({ key, name: serviceName(w.name), kind: 'SERVICE' }, `found in ${w.path}: ${w.kind} ${w.name}`);
      k8sKey.set(w.name, key);
    }
  }

  // The components for those instances.
  for (const [, list] of infraInstances) {
    for (const i of list) {
      const noun = i.comp.kind === 'CACHE' ? 'Cache' : i.comp.kind === 'QUEUE' ? 'Queue' : i.comp.kind === 'GATEWAY' ? 'Proxy' : i.comp.kind === 'STORAGE' ? 'Storage' : 'Database';
      const own = title(i.name.replace(/(?:^|[-_])(?:db|database|cache|redis|queue)$/i, '')).trim();
      add({ ...i.comp, key: `${i.comp.key}:${slug(i.name)}`, name: list.length === 1 || !own ? i.comp.name : `${own} ${noun}` }, i.evidence);
    }
  }

  // 3. Application services from framework dependencies and the folder layout.
  let backend: { tech: string; path: string } | null = null;
  for (const [path, text] of manifests) {
    const lower = text.toLowerCase();
    const hit = BACKEND_RULES.find((b) => b.re.test(lower));
    if (hit && !backend) backend = { tech: hit.tech, path };
    // A front-end framework alone is a browser app. With server-side dependencies (a database driver, Stripe, a server framework) it runs on a server: a web app, not a client.
    if (serverSide(text) && (FRONTEND.test(lower) || NEXT.test(lower))) add({ key: 'webapp', name: 'Web App', kind: 'SERVICE', technology: 'Web app' }, `found in ${path}: a web framework with server-side dependencies`);
    else if (FRONTEND.test(lower)) add({ key: 'web', name: 'Web Client', kind: 'CLIENT', technology: 'Web app' }, `found in ${path}: a front-end framework`);
  }
  const dirs = new Map<string, string>();
  for (const p of snap.paths) {
    if (/(?:^|\/)(?:node_modules|vendor|test|tests|examples?|docs?|\.devcontainer|\.github|e2e|fixtures?)\//i.test(p)) continue;
    // apps/<x>, services/<x>, cmd/<x>, src/<x>, microservices/<x>, backend/<x> with its own build file or Dockerfile (packages/<x> only with a Dockerfile: they are usually libraries)
    const m = /^(?:apps|services|cmd|src|microservices|backend|servers?)\/([A-Za-z0-9_.-]+)\/(?:package\.json|Dockerfile|go\.mod|pom\.xml|requirements\.txt|pyproject\.toml|main\.go|build\.gradle(?:\.kts)?)$/i.exec(p) ?? /^packages\/([A-Za-z0-9_.-]+)\/Dockerfile$/i.exec(p) ?? /^([A-Za-z0-9_.-]+)\/Dockerfile$/i.exec(p) ?? (compose.length === 0 && k8s.length === 0 ? /^([A-Za-z0-9_.-]+)\/(?:pom\.xml|build\.gradle(?:\.kts)?)$/i.exec(p) : null);
    if (m && !dirs.has(m[1]!)) dirs.set(m[1]!, p);
  }
  const dirKey = new Map<string, string>(); // folder name -> component key
  for (const [dir, path] of [...dirs].slice(0, 16)) {
    if (found.has(`svc:${slug(dir)}`)) {
      dirKey.set(dir, `svc:${slug(dir)}`); // the same component Compose or Kubernetes already named
    } else if (WEBISH.test(dir)) {
      const runsOnServer = snap.files[path] !== undefined && serverSide(snap.files[path]!);
      const key = runsOnServer ? `svc:${slug(dir)}` : 'web';
      add(runsOnServer ? { key, name: 'Web App', kind: 'SERVICE', technology: 'Web app' } : { key, name: 'Web Client', kind: 'CLIENT', technology: 'Web app' }, `found in ${path}`);
      dirKey.set(dir, key);
    } else if (!NOT_A_SERVICE.test(dir) && !MONITORING_SERVICE.test(dir)) {
      const key = `svc:${slug(dir)}`;
      add({ key, name: serviceName(dir), kind: 'SERVICE' }, `found in ${path}`);
      dirKey.set(dir, key);
    }
  }
  const isAppService = (c: DetectedComponent) => c.kind === 'SERVICE' && !['auth', 'monitor', 'fn', 'worker', 'jobs'].includes(c.key);
  if (backend && ![...found.values()].some(isAppService)) add({ key: 'api', name: 'API Service', kind: 'SERVICE', technology: backend.tech }, `found in ${backend.path}: a ${backend.tech} web framework`);

  // 4. Data stores, queues, storage, third parties: from dependency and infrastructure files.
  const evidenceText = [...manifests, ...infra].map(([p, t]) => [p, t.toLowerCase()] as const);
  for (const rule of RULES) {
    if (infraInstances.has(rule.comp.key)) continue; // the repository runs its own: that is the component
    const hit = evidenceText.find(([, t]) => rule.re.test(t));
    if (hit) add(rule.comp, `found in ${hit[0]}: ${rule.re.exec(hit[1])?.[0] ?? 'a dependency'}`);
  }
  for (const rule of INFRA_FILE_RULES) {
    const hit = infra.find(([, t]) => rule.re.test(t));
    if (hit) add(rule.comp, `found in ${hit[0]}`);
  }
  const jobHit = evidenceText.find(([, t]) => JOB_RE.test(t));
  if (jobHit) {
    const lib = JOB_RE.exec(jobHit[1])?.[0] ?? 'a job library';
    // Sidekiq, Bull and Celery keep their jobs in Redis (or a broker the repository already runs): the queue is that component, not a second one.
    if (![...found.values()].some((c) => c.kind === 'QUEUE' || c.kind === 'CACHE') && !infraInstances.has('redis')) add({ key: 'jobs', name: 'Job Queue', kind: 'QUEUE', technology: found.has('redis') ? 'Redis' : 'Job queue' }, `found in ${jobHit[0]}: ${lib}`);
    if (![...found.values()].some((c) => /worker|sidekiq/i.test(c.name))) add({ key: 'worker', name: 'Background Worker', kind: 'SERVICE', technology: 'Worker' }, `found in ${jobHit[0]}: ${lib}`);
  }
  if (found.has('rabbit') && !compose.some(([, t]) => /rabbitmq/i.test(t)) && !manifests.some(([, t]) => /amqplib|pika|rabbitmq/i.test(t))) found.delete('rabbit'); // matched only "celery"

  // 5. Something must do the work: a Dockerfile or a runnable repo with no framework found is one application service.
  const dockerfile = snap.paths.find((p) => /(?:^|\/)dockerfile$/i.test(p));
  if (![...found.values()].some(isAppService) && (dockerfile || found.size > 0)) add({ key: 'app', name: `${title(snap.repo)} Service`, kind: 'SERVICE', ...(snap.language ? { technology: snap.language } : {}) }, dockerfile ? `found in ${dockerfile}` : 'the repository has dependencies but no service of its own was named');

  // ----- Connections: only what the files show -----------------------------------------------------------------------------------------

  // Compose: depends_on and links, and environment values that hold another service's address.
  for (const { path, services } of composeParsed) {
    const names = new Set(services.map((s) => s.name.toLowerCase()));
    for (const s of services) {
      const from = composeKey.get(s.name);
      for (const dep of s.dependsOn) connect(from, composeKey.get(dep), `${path}: ${s.name} depends_on ${dep}`);
      for (const link of s.links) connect(from, composeKey.get(link), `${path}: ${s.name} links to ${link}`);
      for (const [k, v] of Object.entries(s.environment)) {
        for (const host of hostsIn(v)) if (host !== s.name.toLowerCase() && names.has(host)) connect(from, composeKey.get(services.find((x) => x.name.toLowerCase() === host)!.name), `${path}: ${s.name} sets ${k} to an address of ${host}`);
      }
    }
  }

  // Kubernetes: environment values that hold another workload's (or its Service's) address.
  const workloadOfHost = new Map<string, string>();
  for (const w of k8sParsed.workloads) workloadOfHost.set(w.name.toLowerCase(), w.name);
  for (const [svc, app] of k8sParsed.services) if (!workloadOfHost.has(svc.toLowerCase()) && app && workloadOfHost.has(app.toLowerCase())) workloadOfHost.set(svc.toLowerCase(), workloadOfHost.get(app.toLowerCase())!);
  for (const w of k8sParsed.workloads) {
    // A whole ConfigMap given to a container (envFrom) shows what the container can see, not what it uses. It counts only when the ConfigMap
    // points at a single place (a database's own config); a shared bag of many addresses proves nothing about any one of them.
    const bagTargets = new Map<string, Set<string>>();
    for (const { value, bag } of w.env) {
      if (!bag) continue;
      for (const host of hostsIn(value)) {
        const t = workloadOfHost.get(host);
        if (t && t !== w.name) bagTargets.set(bag, (bagTargets.get(bag) ?? new Set()).add(t));
      }
    }
    for (const [bag, targets] of bagTargets) if (targets.size > 1 && k8sKey.has(w.name)) reachable.push({ from: k8sKey.get(w.name)!, count: targets.size, config: bag });
    for (const { key, value, from, bag } of w.env) {
      if (bag && (bagTargets.get(bag)?.size ?? 0) > 1) continue;
      for (const host of hostsIn(value)) {
        const target = workloadOfHost.get(host);
        if (target && target !== w.name) connect(k8sKey.get(w.name), k8sKey.get(target), `${w.path}: ${w.name} ${from ? `gets ${key} from ${from}` : `sets ${key}`}, an address of ${host}`);
      }
    }
  }

  // Dependencies: a service's own manifest says what that service uses. A manifest at the root of a repository with one service is that service's.
  const serviceKeys = [...found.values()].filter(isAppService).map((c) => c.key);
  for (const [path, text] of manifests) {
    const dir = serviceDirOf(path);
    // The service a folder belongs to: the one named like it (Compose, Kubernetes or the folder), or one whose name ends the folder's (`spring-petclinic-customers-service` is `customers-service`).
    const ownerFor = (d: string): string | undefined => {
      const s = slug(d);
      const keys = [...found.keys()].filter((k) => k.startsWith('svc:'));
      return dirKey.get(d) ?? keys.find((k) => k === `svc:${s}`) ?? keys.find((k) => k.slice(4).length >= 5 && (s.endsWith(k.slice(4)) || k.slice(4).endsWith(s)));
    };
    const owner = dir ? ownerFor(dir) : serviceKeys.length === 1 && dirs.size === 0 && compose.length === 0 && k8s.length === 0 ? serviceKeys[0] : undefined;
    if (!owner) continue;
    const lower = text.toLowerCase();
    for (const rule of RULES) {
      const m = rule.re.exec(lower);
      if (m) connect(owner, targetOfDependency(rule.comp.key), `${path}: depends on ${m[0]}`);
    }
    const job = JOB_RE.exec(lower);
    if (job) connect(owner, 'jobs', `${path}: depends on ${job[0]}`);
  }

  const components = [...found.values()].slice(0, 20);
  const kept = new Set(components.map((c) => c.key));
  const list = [...edges.values()].filter((e) => kept.has(e.from) && kept.has(e.to));
  const touched = new Set(list.flatMap((e) => [e.from, e.to]));
  return {
    components,
    edges: list,
    unconnected: components.filter((c) => !touched.has(c.key)).map((c) => c.name),
    reachable: reachable.filter((r) => kept.has(r.from)).map((r) => ({ from: components.find((c) => c.key === r.from)!.name, count: r.count, config: r.config })),
    readFiles: Object.keys(snap.files),
  };
}
