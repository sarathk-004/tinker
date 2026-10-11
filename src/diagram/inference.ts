import { archTypeOf, type ArchType } from '@tinker/shared';
import type { AWSServiceIcon, SystemNodeType } from '../types/diagram';

// Helper to clean conversational labels (e.g. "Redis between them" -> "Redis")
export function sanitizeLabel(raw: string): string {
  if (!raw) return 'Service';
  const cleaned = raw
    .replace(/\s+(?:in\s+)?between(?:\s+them|\s+the\s+two|\s+both)?.*$/i, '')
    .trim();
  return cleaned.length > 0 ? cleaned : 'Service';
}

interface Details {
  type: SystemNodeType;
  awsIcon: AWSServiceIcon;
  subType: string;
}

/** What each kind of component looks like on the canvas. The kind itself comes from the one classifier the server and the advisor use. */
const LOOK: Record<ArchType, Details> = {
  client: { type: 'client', awsIcon: 'client', subType: 'Web / Mobile Client' },
  dns: { type: 'gateway', awsIcon: 'route53', subType: 'Amazon Route 53' },
  cdn: { type: 'gateway', awsIcon: 'cloudfront', subType: 'Amazon CloudFront' },
  waf: { type: 'gateway', awsIcon: 'waf', subType: 'AWS WAF' },
  apigateway: { type: 'gateway', awsIcon: 'api-gateway', subType: 'Amazon API Gateway' },
  loadbalancer: { type: 'gateway', awsIcon: 'alb', subType: 'Application Load Balancer' },
  auth: { type: 'service', awsIcon: 'cognito', subType: 'AWS Cognito / Auth' },
  service: { type: 'service', awsIcon: 'ec2', subType: 'Amazon EC2 / Microservice' },
  function: { type: 'service', awsIcon: 'lambda', subType: 'AWS Lambda' },
  worker: { type: 'service', awsIcon: 'ec2', subType: 'Worker' },
  workflow: { type: 'service', awsIcon: 'step-functions', subType: 'AWS Step Functions' },
  cache: { type: 'cache', awsIcon: 'redis', subType: 'ElastiCache / Redis' },
  sql: { type: 'database', awsIcon: 'rds', subType: 'Amazon RDS' },
  nosql: { type: 'database', awsIcon: 'dynamodb', subType: 'DynamoDB' },
  search: { type: 'database', awsIcon: 'opensearch', subType: 'Amazon OpenSearch' },
  warehouse: { type: 'database', awsIcon: 'redshift', subType: 'Amazon Redshift' },
  objectstore: { type: 'storage', awsIcon: 's3', subType: 'Amazon S3' },
  queue: { type: 'queue', awsIcon: 'sqs', subType: 'Amazon SQS' },
  topic: { type: 'queue', awsIcon: 'sns', subType: 'Amazon SNS' },
  stream: { type: 'queue', awsIcon: 'kinesis', subType: 'Amazon Kinesis' },
  external: { type: 'external', awsIcon: 'thirdparty', subType: 'Third-party service' },
  monitor: { type: 'service', awsIcon: 'cloudwatch', subType: 'Amazon CloudWatch' },
  secrets: { type: 'service', awsIcon: 'secrets-manager', subType: 'AWS Secrets Manager' },
  backup: { type: 'storage', awsIcon: 'backup', subType: 'AWS Backup' },
  other: { type: 'service', awsIcon: 'generic', subType: 'Service' },
};

/** Product names are strong evidence (unlike words such as "db" or "api"), so they choose the icon within a kind. */
const PRODUCTS: ReadonlyArray<readonly [RegExp, Partial<Details>]> = [
  [/\bmemcache/i, { awsIcon: 'elasticache', subType: 'Amazon ElastiCache' }],
  [/\bmongo|documentdb/i, { awsIcon: 'documentdb', subType: 'Amazon DocumentDB' }],
  [/\baurora\b/i, { awsIcon: 'aurora', subType: 'Amazon Aurora' }],
  [/\bkafka\b|\bmsk\b/i, { awsIcon: 'kafka', subType: 'Apache Kafka' }],
  [/\brabbit|activemq|\bmq\b/i, { awsIcon: 'mq', subType: 'Amazon MQ' }],
  [/\beventbridge|event bus\b/i, { awsIcon: 'eventbridge', subType: 'Amazon EventBridge' }],
  [/\beks\b|kubernetes|\bk8s\b/i, { awsIcon: 'eks', subType: 'Amazon EKS' }],
  [/\bkms\b/i, { awsIcon: 'kms', subType: 'AWS KMS' }],
  [/\bx-?ray\b/i, { awsIcon: 'xray', subType: 'AWS X-Ray' }],
  [/\bprometheus\b/i, { awsIcon: 'prometheus', subType: 'Prometheus' }],
  [/\bgrafana\b/i, { awsIcon: 'grafana', subType: 'Grafana' }],
  [/\bsentry|datadog|new.?relic/i, { awsIcon: 'cloudwatch', subType: 'Monitoring' }],
];

const KIND_OF_TYPE: Record<SystemNodeType, string> = { client: 'CLIENT', gateway: 'GATEWAY', service: 'SERVICE', database: 'DATABASE', cache: 'CACHE', queue: 'QUEUE', storage: 'STORAGE', external: 'EXTERNAL', generic: 'GENERIC' };

/**
 * Pick the type, icon and technology for a component from its name. The classification is `archTypeOf` from @tinker/shared, the same
 * one the server's AI and the advisor use, so the canvas, the review and tinker can never disagree about what a component is.
 */
export function inferAWSDetails(name: string, explicitType?: SystemNodeType): Details {
  const label = sanitizeLabel(name);
  const archType = archTypeOf({ name: label, kind: KIND_OF_TYPE[explicitType ?? 'generic'] ?? 'GENERIC', technology: null, icon: null });
  const look = LOOK[archType];
  const product = PRODUCTS.find(([re]) => re.test(label) && look.type !== 'client' && archType !== 'other');
  const merged = product ? { ...look, ...product[1] } : look;
  // Nothing recognised: keep what the person chose, and a plain icon for it.
  if (archType === 'other') {
    const type = explicitType ?? 'service';
    return { type, awsIcon: type === 'database' ? 'rds' : type === 'cache' ? 'redis' : 'generic', subType: 'Service' };
  }
  return explicitType ? { ...merged, type: explicitType === 'generic' ? merged.type : explicitType } : merged;
}
