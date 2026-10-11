import { describe, expect, it } from 'vitest';
import { inferAWSDetails } from './inference';

describe('inferring what a new component is', () => {
  it('uses the same classification as the server: words inside a name do not decide it', () => {
    expect(inferAWSDetails('Feedback Service').type).toBe('service'); // not a database because it contains "db"
    expect(inferAWSDetails('Payment API Service').type).toBe('service'); // not a gateway because it contains "api"
    expect(inferAWSDetails('Capital One Service').type).toBe('service'); // not a gateway or a client
    expect(inferAWSDetails('Cache Warmer').type).toBe('service');
    expect(inferAWSDetails('Email Topic Sync').type).toBe('service');
  });

  it('still recognises components by what they are', () => {
    expect(inferAWSDetails('Redis Cache')).toMatchObject({ type: 'cache', awsIcon: 'redis' });
    expect(inferAWSDetails('PostgreSQL')).toMatchObject({ type: 'database', awsIcon: 'rds' });
    expect(inferAWSDetails('DynamoDB')).toMatchObject({ type: 'database', awsIcon: 'dynamodb' });
    expect(inferAWSDetails('Amazon SQS')).toMatchObject({ type: 'queue', awsIcon: 'sqs' });
    expect(inferAWSDetails('Kafka')).toMatchObject({ type: 'queue', awsIcon: 'kafka' });
    expect(inferAWSDetails('API Gateway')).toMatchObject({ type: 'gateway', awsIcon: 'api-gateway' });
    expect(inferAWSDetails('Route 53 DNS')).toMatchObject({ type: 'gateway', awsIcon: 'route53' });
    expect(inferAWSDetails('Payment Worker').type).toBe('service');
    expect(inferAWSDetails('S3 Bucket')).toMatchObject({ type: 'storage', awsIcon: 's3' });
  });

  it('keeps the type the person chose when it recognises nothing', () => {
    expect(inferAWSDetails('Mystery Box', 'database').type).toBe('database');
    expect(inferAWSDetails('Mystery Box').awsIcon).toBe('generic');
  });
});
