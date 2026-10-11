import { describe, expect, it } from 'vitest';
import { archTypeOf, judgeConnection, type ArchNode, type ArchType } from './architecture.ts';

const n = (name: string, kind: string, technology?: string, icon?: string): ArchNode => ({ name, kind, technology, icon });
const judge = (a: ArchNode, b: ArchNode) => judgeConnection(archTypeOf(a), archTypeOf(b));

const CLIENT = n('Web Client', 'CLIENT');
const CDN = n('CloudFront CDN', 'GATEWAY', 'Amazon CloudFront', 'cloudfront');
const DNS = n('Route 53 DNS', 'GATEWAY', 'Amazon Route 53', 'route53');
const NLB = n('Network Load Balancer', 'GATEWAY', 'Elastic Load Balancing', 'elb');
const APIGW = n('API Gateway', 'GATEWAY', 'Amazon API Gateway', 'api-gateway');
const WAF = n('Web Firewall', 'GATEWAY', 'AWS WAF', 'waf');
const COGNITO = n('AWS Cognito', 'SERVICE', 'AWS Cognito (Auth)', 'cognito');
const PAYMENTS = n('Payment Service', 'SERVICE', 'Payments', 'ec2');
const REDIS = n('Redis', 'CACHE');
const RDS = n('Amazon RDS', 'DATABASE', 'Amazon RDS (PostgreSQL)', 'rds');

describe('what a component is', () => {
  it('tells apart the things that are all drawn as gateways', () => {
    const types: Record<string, ArchType> = { CDN: archTypeOf(CDN), DNS: archTypeOf(DNS), NLB: archTypeOf(NLB), APIGW: archTypeOf(APIGW), WAF: archTypeOf(WAF) };
    expect(types).toEqual({ CDN: 'cdn', DNS: 'dns', NLB: 'loadbalancer', APIGW: 'apigateway', WAF: 'waf' });
  });
  it('reads data stores and messaging by what they are', () => {
    expect(archTypeOf(RDS)).toBe('sql');
    expect(archTypeOf(n('Orders table', 'DATABASE', 'DynamoDB'))).toBe('nosql');
    expect(archTypeOf(n('Product search', 'DATABASE', 'Amazon OpenSearch'))).toBe('search');
    expect(archTypeOf(n('Events', 'QUEUE', 'Amazon SNS'))).toBe('topic');
    expect(archTypeOf(n('Click stream', 'QUEUE', 'Amazon Kinesis'))).toBe('stream');
    expect(archTypeOf(n('Jobs', 'QUEUE', 'Amazon SQS'))).toBe('queue');
    expect(archTypeOf(n('Assets', 'STORAGE', 'Amazon S3'))).toBe('objectstore');
    expect(archTypeOf(COGNITO)).toBe('auth');
    expect(archTypeOf(n('CloudWatch', 'SERVICE'))).toBe('monitor');
    expect(archTypeOf(n('Email Worker', 'SERVICE'))).toBe('worker');
    expect(archTypeOf(n('Orders Service', 'SERVICE'))).toBe('service');
    expect(archTypeOf(n('Stripe', 'EXTERNAL'))).toBe('external');
  });
});

describe('the connections from the screenshot', () => {
  it('Route 53 straight to a service is wrong, with the reason and what to do instead', () => {
    const j = judge(DNS, PAYMENTS);
    expect(j.level).toBe('wrong');
    expect(j.reason).toContain('does not forward requests');
    expect(j.instead).toContain('load balancer');
  });
  it('CloudFront straight to a service is discouraged (an origin should sit between)', () => {
    const j = judge(CDN, PAYMENTS);
    expect(j.level).toBe('discouraged');
    expect(j.reason).toContain('origin');
  });
  it('a load balancer talking to a cache is wrong', () => {
    const j = judge(NLB, REDIS);
    expect(j.level).toBe('wrong');
    expect(j.reason).toContain('spreads requests');
  });
});

describe('connections that are right', () => {
  it('the usual request path', () => {
    for (const [a, b] of [[CLIENT, DNS], [DNS, CDN], [CDN, WAF], [WAF, NLB], [CDN, NLB], [CDN, APIGW], [APIGW, PAYMENTS], [NLB, PAYMENTS], [APIGW, COGNITO], [PAYMENTS, REDIS], [PAYMENTS, RDS], [REDIS, RDS]] as const) {
      expect(judge(a, b).level, `${a.name} -> ${b.name}`).toBe('ok');
    }
  });
  it('messaging and data', () => {
    const queue = n('Jobs', 'QUEUE', 'Amazon SQS');
    const worker = n('Email Worker', 'SERVICE');
    expect(judge(PAYMENTS, queue).level).toBe('ok');
    expect(judge(queue, worker).level).toBe('ok');
    expect(judge(worker, RDS).level).toBe('ok');
    expect(judge(RDS, n('Backups', 'STORAGE', 'AWS Backup', 'backup')).level).toBe('ok');
  });
});

describe('connections that are wrong', () => {
  it('clients never reach data stores or queues; data stores do not call anything', () => {
    expect(judge(CLIENT, RDS).level).toBe('wrong');
    expect(judge(CLIENT, REDIS).level).toBe('wrong');
    expect(judge(RDS, PAYMENTS)).toMatchObject({ level: 'wrong', reversed: true });
    expect(judge(RDS, PAYMENTS).reason).toContain('only receives requests');
  });
  it('a service does not call the CDN, DNS or the firewall in front of it', () => {
    expect(judge(PAYMENTS, CDN).level).toBe('wrong');
    expect(judge(PAYMENTS, DNS).level).toBe('wrong');
    expect(judge(PAYMENTS, WAF).level).toBe('wrong');
  });
  it('a client going straight to a service is only discouraged', () => {
    expect(judge(CLIENT, PAYMENTS).level).toBe('discouraged');
  });
});

describe('what a component is is decided by its technology and the noun it ends with, not by every word in its name', () => {
  const t = (name: string, kind = 'SERVICE', technology: string | null = null) => archTypeOf({ name, kind, technology, icon: null });
  it('services named after what they work on are services', () => {
    for (const name of ['Job Board Service', 'Cache Warmer', 'Email Topic Sync', 'Search Service', 'Notification Service', 'Streaming Service', 'Batch Importer']) expect(t(name), name).toBe('service');
  });
  it('the last noun still counts', () => {
    expect(t('Redis Cache')).toBe('cache');
    expect(t('Payment Queue')).toBe('queue');
    expect(t('Email Worker')).toBe('worker');
    expect(t('Kafka Consumer')).toBe('worker');
    expect(t('Redis')).toBe('cache');
  });
  it('a build pipeline is tooling, not a part of the running system', () => {
    expect(t('CI Pipeline')).toBe('other');
    expect(t('Data Pipeline')).toBe('worker');
  });
  it('a component of an unknown type is never called a wrong connection', () => {
    expect(judgeConnection('other', 'service').level).toBe('ok');
    expect(judgeConnection('service', 'other').level).toBe('ok');
  });
});
