import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Cloudflare R2 storage (S3-compatible API).
 *
 * The bucket is private: there is no public bucket URL anywhere in this file and
 * objects are only reachable through short-lived presigned GET URLs generated
 * server-side. Credentials never leave the server process.
 */

export const R2_REQUIRED_ENV = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];

export const DEFAULT_URL_TTL_SECONDS = 300;

const R2_ACCESS_KEY_ID_LENGTH = 32;

export function r2Config(env = process.env) {
  const read = (name) => (typeof env[name] === 'string' ? env[name].trim() : '');
  const config = {
    accountId: read('R2_ACCOUNT_ID'),
    accessKeyId: read('R2_ACCESS_KEY_ID'),
    secretAccessKey: read('R2_SECRET_ACCESS_KEY'),
    bucket: read('R2_BUCKET'),
  };
  const missing = R2_REQUIRED_ENV.filter((name) => !read(name));
  const issues = [];
  if (config.accessKeyId && config.accessKeyId.length !== R2_ACCESS_KEY_ID_LENGTH) {
    issues.push({
      code: 'invalid_access_key_id',
      message: `R2_ACCESS_KEY_ID has ${config.accessKeyId.length} characters, but a Cloudflare R2 Access Key ID must be ${R2_ACCESS_KEY_ID_LENGTH} characters. Use the Access Key ID from the R2 API token, not the Secret Access Key.`,
      note: 'In Cloudflare, open R2 Object Storage, then Manage R2 API Tokens, and copy the 32-character Access Key ID. The longer Secret Access Key belongs only in R2_SECRET_ACCESS_KEY.',
    });
  }
  return { ...config, missing, configured: missing.length === 0, issues };
}

function describeHealthFailure(error) {
  const httpStatus = Number(error?.$metadata?.httpStatusCode) || null;
  const errorCode =
    (typeof error?.Code === 'string' && error.Code) ||
    (typeof error?.name === 'string' && error.name) ||
    null;
  let note = 'Check R2_ACCOUNT_ID, R2_BUCKET and the token permissions (Object Read & Write).';
  if (httpStatus === 404) {
    note = 'R2 could not find this bucket. Check R2_BUCKET and R2_ACCOUNT_ID, and confirm the bucket uses the default jurisdiction.';
  } else if (httpStatus === 403) {
    note = 'R2 denied access. Check R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and that the API token has Object Read & Write for this bucket.';
  } else if (httpStatus === 400) {
    note = 'R2 rejected the request. Check that R2_ACCOUNT_ID is the Cloudflare account ID, not the bucket name.';
  } else if (httpStatus === 301 || httpStatus === 307) {
    note = 'R2 redirected the request. The bucket may belong to another jurisdiction or the account ID is incorrect.';
  } else if (/credential access key/i.test(error?.message || '')) {
    note = 'R2 rejected the Access Key ID format before sending the request. R2_ACCESS_KEY_ID must be the 32-character Access Key ID, not the Secret Access Key.';
  } else if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
    note = 'The R2 endpoint did not respond in time. Check R2_ACCOUNT_ID.';
  }
  return { httpStatus, errorCode, note };
}

export function createR2Storage(config) {
  let client = null;
  const configIssue = config.issues?.[0] ?? null;

  function getClient() {
    if (client) return client;
    if (configIssue) {
      const error = new Error(configIssue.message);
      error.name = 'R2ConfigurationError';
      error.Code = configIssue.code;
      throw error;
    }
    client = new S3Client({
      region: 'auto',
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      // Cloudflare's official JS SDK example uses virtual-hosted style:
      // <bucket>.<account>.r2.cloudflarestorage.com, which the SDK selects by default.
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      // R2 rejects the SDK's newer default checksum headers on presigned URLs.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    return client;
  }

  /** Bound every call so a hung endpoint cannot stall a request. */
  async function send(command, timeoutMs = 20000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await getClient().send(command, { abortSignal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    mode: 'r2',
    driver: 's3',
    persistence: 'permanent',
    private: true,

    async health() {
      if (configIssue) {
        return {
          mode: 'r2',
          driver: 's3',
          configured: true,
          connected: false,
          private: true,
          persistence: 'permanent',
          bucket: config.bucket || null,
          missing: [],
          httpStatus: null,
          errorCode: configIssue.code,
          error: configIssue.message,
          note: configIssue.note,
        };
      }
      try {
        await send(new HeadBucketCommand({ Bucket: config.bucket }), 8000);
        return {
          mode: 'r2',
          driver: 's3',
          configured: true,
          connected: true,
          private: true,
          persistence: 'permanent',
          bucket: config.bucket,
          missing: [],
          error: null,
        };
      } catch (error) {
        const failure = describeHealthFailure(error);
        return {
          mode: 'r2',
          driver: 's3',
          configured: true,
          connected: false,
          private: true,
          persistence: 'permanent',
          bucket: config.bucket || null,
          missing: [],
          httpStatus: failure.httpStatus,
          errorCode: failure.errorCode,
          error: error?.message ?? 'R2 is not reachable.',
          note: failure.note,
        };
      }
    },

    async putObject({ key, body, contentType }) {
      await send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: 'private, max-age=0, no-store',
        }),
      );
      return { key };
    },

    async getObject({ key }) {
      const response = await send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
      const bytes = await response.Body.transformToByteArray();
      return { body: Buffer.from(bytes), contentType: response.ContentType ?? 'application/octet-stream' };
    },

    async deleteObject({ key }) {
      await send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
      return true;
    },

    async signedGetUrl({ key, expiresInSeconds = DEFAULT_URL_TTL_SECONDS, filename = null }) {
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(filename
          ? { ResponseContentDisposition: `attachment; filename="${String(filename).replace(/["\\]/g, '')}"` }
          : {}),
      });
      const url = await getSignedUrl(getClient(), command, { expiresIn: expiresInSeconds });
      return {
        url,
        expiresInSeconds,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
        provider: 'r2',
      };
    },
  };
}
