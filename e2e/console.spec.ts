import { expect, test, type Page } from '@playwright/test';
import { startE2eHarness, type E2eHarness } from './harness.js';
import { SENTINEL_SECRETS } from './mock-emulator.js';

let harness: E2eHarness;

test.beforeAll(async () => {
  harness = await startE2eHarness();
});

test.afterAll(async () => {
  await harness.close();
});

async function openQuickJumpAndSelect(page: Page, query: string, optionLabel: string | RegExp): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k');
  const dialog = page.getByRole('dialog', { name: 'Quick Jump service palette' });
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole('textbox');
  await input.fill(query);
  await dialog.getByRole('option', { name: optionLabel }).first().click();
  await expect(dialog).toBeHidden();
}

async function selectMockTarget(page: Page, port: number): Promise<void> {
  await page.getByRole('button', { name: 'Emulator & Docker Manager' }).click();
  const instancesCard = page.getByRole('region', { name: 'Discovered instances' });
  await expect(instancesCard).toBeVisible();
  const row = instancesCard.locator('tbody tr', { hasText: String(port) });
  await expect(row).toBeVisible();
  const button = row.getByRole('button');
  if ((await button.textContent())?.trim() === 'Use target') {
    await button.click();
  }
  await expect(instancesCard).toContainText(`Active target: 127.0.0.1:${port}`);
}

test('service navigation and Cmd/Ctrl+K Quick Jump work deterministically', async ({ page }) => {
  await page.goto(harness.baseUrl);
  await expect(page.getByRole('heading', { level: 1, name: 'S3' })).toBeVisible();

  await openQuickJumpAndSelect(page, 'dynamodb', /DynamoDB/);
  await expect(page.getByRole('heading', { level: 1, name: 'DynamoDB' })).toBeVisible();

  await openQuickJumpAndSelect(page, 'sqs', /SQS/);
  await expect(page.getByRole('heading', { level: 1, name: 'SQS' })).toBeVisible();
});

test('Instance Manager renders CA fingerprint and attach-only mode when Docker is unavailable', async ({ page }) => {
  await page.goto(harness.baseUrl);
  await selectMockTarget(page, harness.emulatorPort);

  const caCard = page.getByRole('region', { name: 'CA certificate inspector' });
  await expect(caCard).toBeVisible();
  await expect(caCard).toContainText('Trusted path found');
  await expect(caCard).toContainText('SHA-256');

  const dockerCard = page.getByRole('region', { name: 'Opt-in Docker controls' });
  await expect(dockerCard).toBeVisible();
  await expect(dockerCard).toContainText('Disabled (no socket)');
  await expect(dockerCard).toContainText('attach-only mode');
});

test('priority service consoles (S3, DynamoDB, SQS, Secrets/SSM/IAM-STS) operate against mock HTTPS emulator', async ({ page }) => {
  await page.goto(harness.baseUrl);
  await selectMockTarget(page, harness.emulatorPort);

  // S3
  await openQuickJumpAndSelect(page, 's3', /\bS3\b/);
  await expect(page.getByRole('heading', { level: 1, name: 'S3' })).toBeVisible();
  const bucketsPanel = page.getByRole('complementary', { name: 'Buckets' });
  await expect(bucketsPanel).toContainText('demo-bucket');
  await bucketsPanel.getByText('demo-bucket').click();
  await expect(page.getByRole('region', { name: 'S3 Interactive Console' })).toContainText('hello.txt');

  // DynamoDB
  await openQuickJumpAndSelect(page, 'dynamodb', /DynamoDB/);
  await expect(page.getByRole('heading', { level: 1, name: 'DynamoDB' })).toBeVisible();
  const ddbConsole = page.getByRole('region', { name: 'DynamoDB Interactive Console' });
  await expect(ddbConsole).toContainText('orders');
  await ddbConsole.getByText('orders').first().click();
  await expect(ddbConsole).toContainText('ord-1001');

  // SQS
  await openQuickJumpAndSelect(page, 'sqs', /SQS/);
  await expect(page.getByRole('heading', { level: 1, name: 'SQS' })).toBeVisible();
  const queuesPanel = page.getByRole('region', { name: 'Queues' });
  await expect(queuesPanel).toContainText('jobs-queue');
  await queuesPanel.getByText('jobs-queue').first().click();
  await expect(page.getByRole('region', { name: 'Queue Details' })).toBeVisible();

  // Secrets Manager
  await openQuickJumpAndSelect(page, 'secrets', /Secrets Manager/);
  await expect(page.getByRole('heading', { level: 1, name: 'Secrets Manager' })).toBeVisible();
  await expect(page.locator('main')).toContainText('app/db-password');

  // SSM Parameter Store
  await page.getByRole('tab', { name: /SSM/i }).click();
  await expect(page.locator('main')).toContainText('/app/config/token');

  // IAM / STS
  await page.getByRole('tab', { name: /IAM/i }).click();
  await expect(page.locator('main')).toContainText('local-dev');
  await expect(page.locator('main')).toContainText('dev-role');
});

test('API Explorer invokes an STS operation against the mock HTTPS emulator', async ({ page }) => {
  await page.goto(harness.baseUrl);
  await selectMockTarget(page, harness.emulatorPort);

  await openQuickJumpAndSelect(page, 'sts', /\bSTS\b/);
  await page.getByRole('button', { name: 'Smithy API Explorer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Smithy API Explorer' })).toBeVisible();

  const explorer = page.getByRole('region', { name: 'Universal Smithy API Explorer' });
  await expect(explorer).toContainText('GetCallerIdentity');
  await explorer.getByRole('button', { name: /GetCallerIdentity/i }).first().click();
  await explorer.getByRole('button', { name: /Send|Invoke/i }).click();

  await expect(explorer).toContainText('000000000000');
  await expect(explorer).toContainText('user/local-dev');
});

test('Traffic Inspector streams live entries via SSE and redacts sensitive payloads and headers', async ({ page }) => {
  await page.goto(harness.baseUrl);
  await selectMockTarget(page, harness.emulatorPort);

  await page.getByRole('button', { name: 'Traffic Inspector' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Live Traffic Inspector' })).toBeVisible();

  await page.getByRole('button', { name: 'Start Tap' }).click();
  await expect(page.locator('main')).toContainText('LISTENING');

  const tapUrl = 'http://127.0.0.1:9298';

  // 1. Secrets Manager GetSecretValue (SecretString + Authorization header)
  const smRes = await fetch(`${tapUrl}/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-amz-json-1.1',
      'x-amz-target': 'secretsmanager.GetSecretValue',
      authorization: SENTINEL_SECRETS.authorizationHeader,
    },
    body: JSON.stringify({ SecretId: 'app/db-password' }),
  });
  expect(smRes.ok).toBe(true);

  // 2. SSM GetParameter (Value)
  const ssmRes = await fetch(`${tapUrl}/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-amz-json-1.1',
      'x-amz-target': 'AmazonSSM.GetParameter',
    },
    body: JSON.stringify({ Name: '/app/config/token', WithDecryption: true }),
  });
  expect(ssmRes.ok).toBe(true);

  // 3. STS AssumeRole (SecretAccessKey + SessionToken)
  const stsRes = await fetch(`${tapUrl}/?Action=AssumeRole`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'Action=AssumeRole&RoleArn=arn:aws:iam::000000000000:role/dev-role&RoleSessionName=e2e',
  });
  expect(stsRes.ok).toBe(true);

  const listPanel = page.getByRole('region', { name: 'Captured traffic requests' });
  await expect(listPanel).toContainText('Captured Requests (3)');

  const detailsPanel = page.getByRole('region', { name: 'Traffic entry details' });

  // Verify Secrets Manager SecretString and Authorization header are redacted
  await listPanel.getByRole('button', { name: /GetSecretValue/i }).click();
  await expect(detailsPanel).toContainText('[REDACTED]');
  await expect(detailsPanel).not.toContainText(SENTINEL_SECRETS.secretString);

  await detailsPanel.getByRole('tab', { name: 'Headers' }).click();
  await expect(detailsPanel).toContainText('Credential=[REDACTED]/');
  await expect(detailsPanel).toContainText('Signature=[REDACTED]');
  await expect(detailsPanel).not.toContainText('AKIAE2EEXAMPLE123');
  await expect(detailsPanel).not.toContainText('abcdef0123456789');

  // Verify SSM Value is redacted
  await detailsPanel.getByRole('tab', { name: 'Response' }).click();
  await listPanel.getByRole('button', { name: /GetParameter/i }).click();
  await expect(detailsPanel).toContainText('[REDACTED]');
  await expect(detailsPanel).not.toContainText(SENTINEL_SECRETS.ssmValue);

  // Verify STS SecretAccessKey and SessionToken are redacted
  await listPanel.getByRole('button', { name: /AssumeRole/i }).click();
  await expect(detailsPanel).toContainText('[REDACTED]');
  await expect(detailsPanel).not.toContainText(SENTINEL_SECRETS.secretAccessKey);
  await expect(detailsPanel).not.toContainText(SENTINEL_SECRETS.sessionToken);

  await page.getByRole('button', { name: 'Stop Tap' }).click();
  await expect(page.locator('main')).toContainText('STOPPED');
});
