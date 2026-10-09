import type { NodeKind } from '@tinker/shared';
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
  { re: /\b(?:client-cognito|amazon-cognito|aws_cognito|auth0|firebase-admin|clerk|supabase)\b/, comp: { key: 'auth', name: 'Sign-in Provider', kind: 'SERVICE', technology: 'Auth provider' } },
  { re: /\b(?:sentry|datadog|newrelic|prometheus|client-cloudwatch|opentelemetry)\b/, comp: { key: 'monitor', name: 'Monitoring', kind: 'SERVICE', technology: 'Monitoring' } },
];

/** Sign-in: a managed provider, or a library the app uses itself. Either way the system has a sign-in part. */
const AUTH_RULES: Rule[] = [
  { re: /\b(?:client-cognito|amazon-cognito|aws_cognito|auth0|firebase-admin|firebase\/auth|clerk|keycloak|okta|supabase\/auth-helpers|supabase-js)\b|@clerk\/|@auth0\//, comp: { key: 'auth', name: 'Sign-in Provider', kind: 'SERVICE', technology: 'Auth provider' } },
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

/** Service names and images from a Docker Compose file (indentation based: no YAML library). */
export function composeServices(text: string): Array<{ name: string; image: string | null; build: boolean }> {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^services\s*:\s*$/.test(l));
  if (start < 0) return [];
  const out: Array<{ name: string; image: string | null; build: boolean }> = [];
  let current: { name: string; image: string | null; build: boolean } | null = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) && !/^\s*#/.test(line)) break; // next top-level key
    const svc = /^ {2}([A-Za-z0-9_.-]+)\s*:\s*$/.exec(line);
    if (svc) {
      current = { name: svc[1]!, image: null, build: false };
      out.push(current);
      continue;
    }
    if (!current) continue;
    const image = /^ {4}image\s*:\s*["']?([^\s"'#]+)/.exec(line);
    if (image) current.image = image[1]!.toLowerCase();
    if (/^ {4}build\s*:/.test(line)) current.build = true;
  }
  return out;
}

export interface Detection {
  components: DetectedComponent[];
  /** What was read, for the reply. */
  readFiles: string[];
}

export function detectSystem(snap: RepoSnapshot): Detection {
  const found = new Map<string, DetectedComponent>();
  const add = (c: Omit<DetectedComponent, 'evidence'>, evidence: string) => {
    if (!found.has(c.key) && ![...found.values()].some((f) => f.name === c.name)) found.set(c.key, { ...c, evidence });
  };

  const files = Object.entries(snap.files);
  const manifests = files.filter(([p]) => /(?:package\.json|requirements\.txt|pyproject\.toml|pipfile|pom\.xml|build\.gradle(?:\.kts)?|go\.mod|gemfile|composer\.json|cargo\.toml)$/i.test(p));
  const infra = files.filter(([p]) => /\.tf$|serverless\.ya?ml$|template\.ya?ml$/i.test(p));
  const compose = files.filter(([p]) => /(?:docker-)?compose\.ya?ml$/i.test(p));

  // 1. Services: Compose first (they name the real moving parts), then framework dependencies, then the folder layout.
  for (const [path, text] of compose) {
    for (const s of composeServices(text)) {
      const infraHit = s.image ? INFRA_IMAGES.find((i) => i.re.test(s.image!)) : undefined;
      if (infraHit) add(infraHit.comp, `${path} (${s.image})`);
      else if (MONITORING_SERVICE.test(s.name) || (s.image && MONITORING_SERVICE.test(s.image))) add({ key: 'monitor', name: 'Monitoring', kind: 'SERVICE', technology: 'Monitoring' }, `${path} (service ${s.name})`);
      else if ((s.build || s.image) && !NOT_A_SERVICE.test(s.name)) {
        const web = false; // a Compose service called "web" is a server process, not a browser
        const gateway = /gateway/i.test(s.name);
        add({ key: `svc:${s.name}`, name: web ? 'Web Client' : gateway ? 'API Gateway' : serviceName(s.name), kind: web ? 'CLIENT' : gateway ? 'GATEWAY' : 'SERVICE', ...(gateway ? { technology: 'API gateway' } : {}) }, `${path} (service ${s.name})`);
      }
    }
  }

  let backend: { tech: string; path: string } | null = null;
  for (const [path, text] of manifests) {
    const lower = text.toLowerCase();
    const hit = BACKEND_RULES.find((b) => b.re.test(lower));
    if (hit && !backend) backend = { tech: hit.tech, path };
    if (FRONTEND.test(lower)) add({ key: 'web', name: 'Web Client', kind: 'CLIENT', technology: 'Web app' }, path);
    if (NEXT.test(lower)) add({ key: 'webapp', name: 'Web App', kind: 'SERVICE', technology: 'Server-rendered web app' }, path);
  }

  const dirs = new Map<string, string>();
  for (const p of snap.paths) {
    if (/(?:^|\/)(?:node_modules|vendor|test|tests|examples?|docs?|\.devcontainer|\.github|e2e|fixtures?)\//i.test(p)) continue;
    // apps/<x>, services/<x>, cmd/<x>, src/<x>, microservices/<x>, backend/<x> with its own build file or Dockerfile (packages/<x> only with a Dockerfile: they are usually libraries)
    const m = /^(?:apps|services|cmd|src|microservices|backend|servers?)\/([A-Za-z0-9_.-]+)\/(?:package\.json|Dockerfile|go\.mod|pom\.xml|requirements\.txt|pyproject\.toml|main\.go|build\.gradle(?:\.kts)?)$/i.exec(p) ?? /^packages\/([A-Za-z0-9_.-]+)\/Dockerfile$/i.exec(p) ?? /^([A-Za-z0-9_.-]+)\/Dockerfile$/i.exec(p);
    if (m && !dirs.has(m[1]!)) dirs.set(m[1]!, p);
  }
  for (const [dir, path] of [...dirs].slice(0, 12)) {
    if (WEBISH.test(dir)) add({ key: 'web', name: 'Web Client', kind: 'CLIENT', technology: 'Web app' }, path);
    else if (!NOT_A_SERVICE.test(dir) && !MONITORING_SERVICE.test(dir)) add({ key: `svc:${dir}`, name: serviceName(dir), kind: 'SERVICE' }, path);
  }
  const hasServices = () => [...found.values()].some((c) => c.kind === 'SERVICE' && !['auth', 'monitor', 'fn', 'worker'].includes(c.key));
  if (backend && !hasServices()) add({ key: 'api', name: 'API Service', kind: 'SERVICE', technology: backend.tech }, backend.path);

  // 2. Data stores, queues, storage, third parties: from dependency and infrastructure files, and Compose images.
  const evidenceText = [...manifests, ...infra].map(([p, t]) => [p, t.toLowerCase()] as const);
  for (const rule of [...DATA_RULES, ...EXTERNAL_RULES.filter((r) => r.comp.key !== 'auth'), ...AUTH_RULES]) {
    const hit = evidenceText.find(([, t]) => rule.re.test(t));
    if (hit) add(rule.comp, hit[0]);
  }
  for (const rule of INFRA_FILE_RULES) {
    const hit = infra.find(([, t]) => rule.re.test(t));
    if (hit) add(rule.comp, hit[0]);
  }
  // Background jobs: a queue of jobs and a worker that runs them.
  const jobHit = evidenceText.find(([, t]) => JOB_RE.test(t));
  if (jobHit) {
    if (![...found.values()].some((c) => c.kind === 'QUEUE')) add({ key: 'jobs', name: 'Job Queue', kind: 'QUEUE', technology: found.has('redis') ? 'Redis' : 'Job queue' }, jobHit[0]);
    if (![...found.values()].some((c) => /worker|sidekiq/i.test(c.name))) add({ key: 'worker', name: 'Background Worker', kind: 'SERVICE', technology: 'Worker' }, jobHit[0]);
  }
  // Redis + a queue library (bullmq...) means a queue on Redis, not a second component.
  if (found.has('rabbit') && !compose.some(([, t]) => /rabbitmq/i.test(t)) && !manifests.some(([, t]) => /amqplib|pika|rabbitmq/i.test(t))) found.delete('rabbit'); // matched only "celery"

  // 3. Something must do the work: a Dockerfile or a runnable repo with no framework found is one app service.
  const hasService = [...found.values()].some((c) => c.kind === 'SERVICE' && !['auth', 'monitor', 'fn', 'worker'].includes(c.key));
  const dockerfile = snap.paths.find((p) => /(?:^|\/)dockerfile$/i.test(p));
  if (!hasService && (dockerfile || found.size > 0)) add({ key: 'app', name: title(snap.repo) + ' Service', kind: 'SERVICE', ...(snap.language ? { technology: snap.language } : {}) }, dockerfile ?? 'dependencies');

  // What every system has but a repository rarely says: its users, and a front door when there are several services. Marked as assumed.
  const all = () => [...found.values()];
  const backendServices = all().filter((c) => c.kind === 'SERVICE' && !['auth', 'monitor', 'fn', 'worker'].includes(c.key) && !WORKERISH.test(c.name));
  if (backendServices.length > 0 && !all().some((c) => c.kind === 'CLIENT')) add({ key: 'client', name: 'Web Client', kind: 'CLIENT', technology: 'Web app' }, 'assumed');
  if (backendServices.length >= 2 && !all().some((c) => c.kind === 'GATEWAY')) add({ key: 'gateway', name: 'API Gateway', kind: 'GATEWAY', technology: 'API gateway' }, 'assumed');

  return { components: [...found.values()].slice(0, 16), readFiles: Object.keys(snap.files) };
}
