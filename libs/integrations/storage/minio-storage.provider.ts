import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac } from 'node:crypto';
import type { DocumentStorageProvider } from './storage-provider';

const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');

@Injectable()
export class MinioStorageProvider implements DocumentStorageProvider {
  private readonly logger = new Logger(MinioStorageProvider.name);
  private readonly origin: string;
  private readonly bucket: string;
  private readonly accessKey: string;
  private readonly secretKey: string;
  private bucketReady: Promise<void> | null = null;

  constructor(config: ConfigService) {
    const endpoint = config.getOrThrow<string>('MINIO_ENDPOINT');
    const port = config.get<number>('MINIO_PORT', 9000);
    const protocol = config.get<string>('MINIO_USE_SSL') === 'true' ? 'https' : 'http';
    this.origin = `${protocol}://${endpoint}:${port}`;
    this.bucket = config.get<string>('MINIO_BUCKET', 'knowledge-documents');
    this.accessKey = config.getOrThrow<string>('MINIO_ACCESS_KEY');
    this.secretKey = config.getOrThrow<string>('MINIO_SECRET_KEY');
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.ensureBucket();
    const response = await this.request('PUT', key, body, contentType);
    if (!response.ok) {
      this.logger.error(`MinIO object upload failed with HTTP ${response.status}.`);
      throw new ServiceUnavailableException('Document storage is unavailable.');
    }
  }

  async getObject(key: string): Promise<Buffer> {
    const response = await this.request('GET', key);
    if (response.status === 404) throw new NotFoundException('Document content not found');
    if (!response.ok) {
      this.logger.error(`MinIO object download failed with HTTP ${response.status}.`);
      throw new ServiceUnavailableException('Document storage is unavailable.');
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async deleteObject(key: string): Promise<void> {
    const response = await this.request('DELETE', key);
    if (response.status === 404 || response.ok) return;
    this.logger.error(`MinIO object deletion failed with HTTP ${response.status}.`);
    throw new ServiceUnavailableException('Document storage is unavailable.');
  }

  private async ensureBucket(): Promise<void> {
    if (!this.bucketReady) {
      this.bucketReady = this.createBucketIfMissing().catch((error: unknown) => {
        this.bucketReady = null;
        throw error;
      });
    }
    return this.bucketReady;
  }

  private async createBucketIfMissing(): Promise<void> {
    const head = await this.request('HEAD');
    if (head.ok) return;
    if (head.status !== 404) {
      this.logger.error(`MinIO bucket check failed with HTTP ${head.status}.`);
      throw new ServiceUnavailableException('Document storage is unavailable.');
    }

    const create = await this.request('PUT', undefined, Buffer.alloc(0));
    if (!create.ok && create.status !== 409) {
      this.logger.error(`MinIO bucket creation failed with HTTP ${create.status}.`);
      throw new ServiceUnavailableException('Document storage is unavailable.');
    }
  }

  private async request(
    method: string,
    key?: string,
    body?: Buffer,
    contentType?: string,
  ): Promise<Response> {
    const uri = this.objectUri(key);
    const url = new URL(uri, this.origin);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = body ? createHash('sha256').update(body).digest('hex') : EMPTY_SHA256;
    const headersToSign: Array<[string, string]> = [
      ['host', url.host],
      ['x-amz-content-sha256', payloadHash],
      ['x-amz-date', amzDate],
    ];
    if (contentType) headersToSign.push(['content-type', contentType]);
    headersToSign.sort(([left], [right]) => left.localeCompare(right));

    const canonicalHeaders = headersToSign
      .map(([name, value]) => `${name}:${value.trim().replace(/\s+/g, ' ')}\n`)
      .join('');
    const signedHeaders = headersToSign.map(([name]) => name).join(';');
    const canonicalRequest = [
      method,
      url.pathname,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');
    const scope = `${dateStamp}/us-east-1/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');
    const signingKey = this.signingKey(dateStamp);
    const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
    const headers = new Headers({
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    });
    if (contentType) headers.set('content-type', contentType);

    try {
      return await fetch(url, { method, headers, body: method === 'PUT' ? (body ?? Buffer.alloc(0)) : undefined });
    } catch {
      throw new ServiceUnavailableException('Document storage is unavailable.');
    }
  }

  private objectUri(key?: string): string {
    const bucketPath = encodeURIComponent(this.bucket);
    if (!key) return `/${bucketPath}`;
    const objectPath = key.split('/').map((segment) => encodeURIComponent(segment)).join('/');
    return `/${bucketPath}/${objectPath}`;
  }

  private signingKey(dateStamp: string): Buffer {
    const dateKey = createHmac('sha256', `AWS4${this.secretKey}`).update(dateStamp).digest();
    const regionKey = createHmac('sha256', dateKey).update('us-east-1').digest();
    const serviceKey = createHmac('sha256', regionKey).update('s3').digest();
    return createHmac('sha256', serviceKey).update('aws4_request').digest();
  }
}
