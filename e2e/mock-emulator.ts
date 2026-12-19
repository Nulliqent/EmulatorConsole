import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';

export const SENTINEL_SECRETS = {
  secretString: 'e2e-sentinel-db-password-9f8a7c',
  ssmValue: 'e2e-sentinel-ssm-token-4b2d1e',
  secretAccessKey: 'e2e-sentinel-sts-secret-key-7c3e5a',
  sessionToken: 'e2e-sentinel-sts-session-token-2d6f8b',
  authorizationHeader:
    'AWS4-HMAC-SHA256 Credential=AKIAE2EEXAMPLE123/20261219/us-east-1/secretsmanager/aws4_request, SignedHeaders=host;x-amz-date, Signature=abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
} as const;

export interface MockEmulatorHandle {
  port: number;
  emulatorHomeDir: string;
  caPath: string;
  close: () => Promise<void>;
}

function generateLoopbackCert(certDir: string): { key: Buffer; cert: Buffer } {
  const keyPath = join(certDir, 'key.pem');
  const certPath = join(certDir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost',
    ],
    { stdio: 'ignore' },
  );
  return {
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
  };
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown, contentType = 'application/x-amz-json-1.1'): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendXml(res: ServerResponse, status: number, xml: string): void {
  res.writeHead(status, {
    'content-type': 'application/xml',
    'content-length': Buffer.byteLength(xml),
  });
  res.end(xml);
}

function handleDynamoDb(operation: string, res: ServerResponse): void {
  if (operation === 'ListTables') {
    sendJson(res, 200, { TableNames: ['orders'] }, 'application/x-amz-json-1.0');
    return;
  }
  if (operation === 'DescribeTable') {
    sendJson(
      res,
      200,
      {
        Table: {
          TableName: 'orders',
          TableStatus: 'ACTIVE',
          ItemCount: 1,
          TableSizeBytes: 128,
          KeySchema: [{ AttributeName: 'orderId', KeyType: 'HASH' }],
          AttributeDefinitions: [{ AttributeName: 'orderId', AttributeType: 'S' }],
        },
      },
      'application/x-amz-json-1.0',
    );
    return;
  }
  if (operation === 'Scan' || operation === 'Query') {
    sendJson(
      res,
      200,
      {
        Items: [
          {
            orderId: { S: 'ord-1001' },
            status: { S: 'SHIPPED' },
            total: { N: '42' },
          },
        ],
        Count: 1,
        ScannedCount: 1,
      },
      'application/x-amz-json-1.0',
    );
    return;
  }
  sendJson(res, 200, {}, 'application/x-amz-json-1.0');
}

function handleSqs(operation: string, port: number, res: ServerResponse): void {
  const queueUrl = `https://127.0.0.1:${port}/000000000000/jobs-queue`;
  if (operation === 'ListQueues') {
    sendJson(res, 200, { QueueUrls: [queueUrl] }, 'application/x-amz-json-1.0');
    return;
  }
  if (operation === 'GetQueueAttributes') {
    sendJson(
      res,
      200,
      {
        Attributes: {
          ApproximateNumberOfMessages: '1',
          ApproximateNumberOfMessagesNotVisible: '0',
          VisibilityTimeout: '30',
        },
      },
      'application/x-amz-json-1.0',
    );
    return;
  }
  if (operation === 'ReceiveMessage') {
    sendJson(
      res,
      200,
      {
        Messages: [
          {
            MessageId: 'msg-001',
            ReceiptHandle: 'receipt-001',
            Body: 'hello-from-mock-sqs',
          },
        ],
      },
      'application/x-amz-json-1.0',
    );
    return;
  }
  sendJson(res, 200, {}, 'application/x-amz-json-1.0');
}

function handleSecretsManager(operation: string, res: ServerResponse): void {
  if (operation === 'ListSecrets') {
    sendJson(res, 200, {
      SecretList: [
        {
          Name: 'app/db-password',
          ARN: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:app/db-password-AbCdEf',
          Description: 'Mock database password secret',
        },
      ],
    });
    return;
  }
  if (operation === 'GetSecretValue') {
    sendJson(res, 200, {
      Name: 'app/db-password',
      ARN: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:app/db-password-AbCdEf',
      VersionId: 'v1',
      SecretString: SENTINEL_SECRETS.secretString,
    });
    return;
  }
  sendJson(res, 200, { Name: 'app/db-password', VersionId: 'v1' });
}

function handleSsm(operation: string, res: ServerResponse): void {
  if (operation === 'DescribeParameters') {
    sendJson(res, 200, {
      Parameters: [
        {
          Name: '/app/config/token',
          Type: 'SecureString',
          Version: 1,
        },
      ],
    });
    return;
  }
  if (operation === 'GetParameter') {
    sendJson(res, 200, {
      Parameter: {
        Name: '/app/config/token',
        Type: 'SecureString',
        Value: SENTINEL_SECRETS.ssmValue,
        Version: 1,
      },
    });
    return;
  }
  sendJson(res, 200, { Version: 1 });
}

function handleQueryProtocol(action: string, res: ServerResponse): void {
  if (action === 'ListUsers') {
    sendXml(
      res,
      200,
      `<ListUsersResponse><ListUsersResult><Users><member><UserName>local-dev</UserName><UserId>AIDAEXAMPLE123</UserId><Arn>arn:aws:iam::000000000000:user/local-dev</Arn><Path>/</Path></member></Users><IsTruncated>false</IsTruncated></ListUsersResult></ListUsersResponse>`,
    );
    return;
  }
  if (action === 'ListRoles') {
    sendXml(
      res,
      200,
      `<ListRolesResponse><ListRolesResult><Roles><member><RoleName>dev-role</RoleName><RoleId>AROAEXAMPLE123</RoleId><Arn>arn:aws:iam::000000000000:role/dev-role</Arn><Path>/</Path></member></Roles><IsTruncated>false</IsTruncated></ListRolesResult></ListRolesResponse>`,
    );
    return;
  }
  if (action === 'GetCallerIdentity') {
    sendXml(
      res,
      200,
      `<GetCallerIdentityResponse><GetCallerIdentityResult><Account>000000000000</Account><Arn>arn:aws:iam::000000000000:user/local-dev</Arn><UserId>AIDAEXAMPLE123</UserId></GetCallerIdentityResult></GetCallerIdentityResponse>`,
    );
    return;
  }
  if (action === 'AssumeRole') {
    sendXml(
      res,
      200,
      `<AssumeRoleResponse><AssumeRoleResult><Credentials><AccessKeyId>ASIAE2EEXAMPLE123</AccessKeyId><SecretAccessKey>${SENTINEL_SECRETS.secretAccessKey}</SecretAccessKey><SessionToken>${SENTINEL_SECRETS.sessionToken}</SessionToken><Expiration>2027-01-01T00:00:00Z</Expiration></Credentials><AssumedRoleUser><Arn>arn:aws:sts::000000000000:assumed-role/dev-role/e2e</Arn><AssumedRoleId>AROAEXAMPLE123:e2e</AssumedRoleId></AssumedRoleUser></AssumeRoleResult></AssumeRoleResponse>`,
    );
    return;
  }
  sendXml(res, 200, `<Response><Result><Ok>true</Ok></Result></Response>`);
}

function handleS3(pathname: string, res: ServerResponse): void {
  if (pathname === '/' || pathname === '') {
    sendXml(
      res,
      200,
      `<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult><Owner><ID>local</ID><DisplayName>local</DisplayName></Owner><Buckets><Bucket><Name>demo-bucket</Name><CreationDate>2026-01-01T00:00:00.000Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>`,
    );
    return;
  }
  if (pathname === '/demo-bucket') {
    sendXml(
      res,
      200,
      `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>demo-bucket</Name><Prefix></Prefix><KeyCount>1</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated><Contents><Key>hello.txt</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"abc123"</ETag><Size>11</Size><StorageClass>STANDARD</StorageClass></Contents></ListBucketResult>`,
    );
    return;
  }
  if (pathname === '/demo-bucket/hello.txt') {
    const text = 'hello world';
    res.writeHead(200, {
      'content-type': 'text/plain',
      'content-length': Buffer.byteLength(text),
      etag: '"abc123"',
    });
    res.end(text);
    return;
  }
  sendXml(res, 200, `<Ok/>`);
}

function handleTargetRequest(target: string, port: number, res: ServerResponse): boolean {
  const [prefix, operation = ''] = target.split('.');
  if (prefix === 'DynamoDB_20120810') {
    handleDynamoDb(operation, res);
    return true;
  }
  if (prefix === 'AmazonSQS') {
    handleSqs(operation, port, res);
    return true;
  }
  if (prefix === 'secretsmanager') {
    handleSecretsManager(operation, res);
    return true;
  }
  if (prefix === 'AmazonSSM') {
    handleSsm(operation, res);
    return true;
  }
  return false;
}

export async function startMockEmulator(tempRoot: string): Promise<MockEmulatorHandle> {
  const certDir = join(tempRoot, 'certs');
  const emulatorHomeDir = join(tempRoot, 'emulator-home');
  mkdirSync(certDir, { recursive: true });
  mkdirSync(emulatorHomeDir, { recursive: true });

  const { key, cert } = generateLoopbackCert(certDir);
  let boundPort = 0;

  const server = https.createServer({ key, cert }, async (req, res) => {
    const url = new URL(req.url ?? '/', 'https://127.0.0.1');
    if (url.pathname === '/__admin/health') {
      sendJson(res, 200, { status: 'ok', version: '1.0.1325', memoryMb: 42 }, 'application/json');
      return;
    }

    const body = await readRequestBody(req);
    const target = typeof req.headers['x-amz-target'] === 'string' ? req.headers['x-amz-target'] : '';
    if (target && handleTargetRequest(target, boundPort, res)) {
      return;
    }

    const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';
    const formAction = contentType.includes('application/x-www-form-urlencoded')
      ? new URLSearchParams(body).get('Action')
      : null;
    const action = formAction ?? url.searchParams.get('Action');
    if (action) {
      handleQueryProtocol(action, res);
      return;
    }

    handleS3(url.pathname, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        boundPort = addr.port;
      }
      resolve();
    });
  });

  const portDir = join(emulatorHomeDir, String(boundPort));
  mkdirSync(portDir, { recursive: true });
  const caPath = join(portDir, 'ca.pem');
  writeFileSync(caPath, cert);

  return {
    port: boundPort,
    emulatorHomeDir,
    caPath,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
