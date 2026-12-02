import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

type Config = { description: string; enabled: boolean; rollout_percent: number };
type Project = { id: string; name: string };
type Flag = Config & { id: string; project_id: string; environment: string; key: string; revision: number; updated_at: string };
type History = { id: string; revision: number; operation: string; previous: Config | null; current: Config };
type Detail = { flag: Flag; history: History[] };
type Evaluation = { project_id: string; environment: string; flag_key: string; subject_id: string; result: boolean; reason: string; enabled: boolean | null; rollout_percent: number | null; revision: number | null; bucket: number; threshold: number | null; algorithm: string };
const headers = { Origin: 'http://127.0.0.1:8039', 'X-Requested-With': 'Project100' };
const scope = (project = 'p1', environment = 'development') => `/api/projects/${project}/environments/${environment}`;
async function get<T>(request: APIRequestContext, path: string): Promise<T> { const response = await request.get(path); expect(response.ok()).toBe(true); return await response.json() as T; }
async function apiEvaluate(request: APIRequestContext, project: string, environment: string, key: string, subject: string) {
  const response = await request.post(`${scope(project, environment)}/evaluate`, { headers, data: { flag_key: key, subject_id: subject } });
  expect(response.status()).toBe(200); return await response.json() as Evaluation;
}
async function fixture(request: APIRequestContext, name: string) {
  const projectResponse = await request.post('/api/projects', { headers, data: { name, description: 'Fictional browser configuration workspace.' } });
  expect(projectResponse.status()).toBe(201); const project = await projectResponse.json() as Project;
  const flagResponse = await request.post(`${scope(project.id)}/flags`, { headers, data: { key: 'browser_flag', description: 'Original fictional configuration.', enabled: false, rollout_percent: 25 } });
  expect(flagResponse.status()).toBe(201); return { project, detail: await flagResponse.json() as Detail };
}
async function open(page: Page, project = 'p1', environment = 'development') {
  await page.goto('/');
  await expect(page.getByLabel('Project', { exact: true })).toBeEnabled();
  if (project !== 'p1') await page.getByLabel('Project', { exact: true }).selectOption(project);
  if (environment !== 'development') await page.getByLabel('Environment', { exact: true }).selectOption(environment);
  await expect(page.getByRole('button', { name: 'Create flag', exact: true })).toBeEnabled();
}
async function selectFlag(page: Page, key: string) {
  await page.getByRole('button', { name: `Open flag ${key}`, exact: true }).click();
  await expect(page.getByRole('table', { name: 'Configuration history for selected flag', exact: true })).toBeVisible();
}
async function evaluate(page: Page, project: string, environment: string, key: string, subject: string) {
  await page.getByLabel('Evaluation flag key', { exact: true }).fill(key);
  await page.getByLabel('Fictional subject ID', { exact: true }).fill(subject);
  const pending = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `${scope(project, environment)}/evaluate`);
  await page.getByRole('button', { name: 'Evaluate flag', exact: true }).click();
  const response = await pending; expect(response.status()).toBe(200);
  const result = await response.json() as Evaluation;
  const region = page.getByRole('region', { name: 'Evaluation result', exact: true });
  await expect(region).toBeVisible();
  const value = (label: string) => region.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');
  await expect(value('Bucket')).toHaveText(String(result.bucket));
  await expect(value('Threshold')).toHaveText(result.threshold === null ? 'Not configured' : String(result.threshold));
  await expect(value('Server revision')).toHaveText(result.revision === null ? 'Missing flag' : String(result.revision));
  await expect(value('Reason').locator('code')).toHaveText(result.reason);
  await expect(region.getByText(result.result ? 'True · feature enabled' : 'False · feature disabled', { exact: true })).toBeVisible();
  await expect(region).toContainText(result.algorithm);
  return result;
}
async function save(page: Page, project: string, key: string) {
  const pending = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === `${scope(project)}/flags/${key}`);
  await page.getByRole('button', { name: 'Save configuration', exact: true }).click();
  const response = await pending; expect(response.status()).toBe(200); return await response.json() as Detail;
}
async function historyMatches(page: Page, detail: Detail) {
  const rows = page.getByRole('table', { name: 'Configuration history for selected flag', exact: true }).locator('tbody tr');
  await expect(rows).toHaveCount(detail.history.length);
  for (const [index, event] of detail.history.entries()) {
    const cells = rows.nth(index).locator('th, td');
    await expect(cells.nth(0)).toHaveText(String(event.revision));
    await expect(cells.nth(1)).toHaveText(event.operation === 'created' ? 'Created' : 'Updated');
    await expect(cells.nth(3)).toHaveText(event.current.enabled ? 'Yes' : 'No');
    await expect(cells.nth(4)).toHaveText(`${event.current.rollout_percent}%`);
    await expect(cells.nth(5)).toHaveText(event.current.description || '(No description)');
  }
}

// Keep all seeded configuration unchanged until screenshots and boundary tests finish.
for (const width of [375, 768, 1440]) {
  test(`pristine ${width}px keyboard, accessibility, overflow and screenshot`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 1000 });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await open(page);
    expect((await get<Flag[]>(request, `${scope()}/flags`)).map(flag => [flag.key, flag.enabled, flag.rollout_percent, flag.revision])).toEqual([['compact_navigation', false, 100, 1], ['new_checkout', true, 50, 1], ['search_preview', true, 0, 1]]);
    await expect(page.getByRole('button', { name: /^Open flag / })).toHaveCount(3);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to flag workspace', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Create project', exact: true }).click();
    await expect(page.getByRole('dialog').getByLabel('Project name', { exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await selectFlag(page, 'new_checkout');
    await expect(page.getByText('Current revision 1', { exact: true })).toBeVisible();
    expect(await evaluate(page, 'p1', 'development', 'new_checkout', 'SYN-ALPHA')).toMatchObject({ bucket: 2677, threshold: 5000, result: true, reason: 'included', revision: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(errors).toEqual([]);
    await page.evaluate(() => document.fonts.ready); await page.evaluate(() => window.scrollTo(0, 0));
    await mkdir(resolve('../docs/screenshots'), { recursive: true });
    await page.screenshot({ path: resolve(`../docs/screenshots/flags-${width}.png`), fullPage: true, animations: 'disabled' });
  });
}

test('real evaluation proves exact half-open rollout boundary and safe missing/disabled/zero/full defaults', async ({ page, request }) => {
  await open(page); await selectFlag(page, 'new_checkout');
  const included = await evaluate(page, 'p1', 'development', 'new_checkout', 'SYN-02307');
  expect(included).toMatchObject({ bucket: 4999, threshold: 5000, result: true, reason: 'included', revision: 1, algorithm: 'sha256-json-v1' });
  expect(await evaluate(page, 'p1', 'development', 'new_checkout', 'SYN-07275')).toMatchObject({ bucket: 5000, threshold: 5000, result: false, reason: 'excluded', revision: 1 });
  expect(await evaluate(page, 'p1', 'development', 'new_checkout', 'SYN-00135')).toMatchObject({ bucket: 0, result: true });
  expect(await evaluate(page, 'p1', 'development', 'new_checkout', 'SYN-03273')).toMatchObject({ bucket: 9999, result: false });
  expect(await evaluate(page, 'p1', 'development', 'compact_navigation', 'SYN-ALPHA')).toMatchObject({ bucket: 8445, threshold: 10000, result: false, reason: 'disabled', enabled: false });
  expect(await evaluate(page, 'p1', 'development', 'search_preview', 'SYN-ALPHA')).toMatchObject({ threshold: 0, result: false, reason: 'zero_rollout' });
  const missing = await evaluate(page, 'p1', 'development', 'missing_flag', 'SYN-ALPHA');
  expect(missing).toMatchObject({ result: false, reason: 'missing', enabled: null, rollout_percent: null, threshold: null, revision: null });
  expect(await apiEvaluate(request, 'p1', 'development', 'missing_flag', 'SYN-ALPHA')).toEqual(missing);
  await page.getByLabel('Environment', { exact: true }).selectOption('staging');
  expect(await evaluate(page, 'p1', 'staging', 'compact_navigation', 'SYN-ALPHA')).toMatchObject({ result: true, reason: 'full_rollout', enabled: true, rollout_percent: 100, threshold: 10000 });
  await page.getByLabel('Environment', { exact: true }).selectOption('development');
  await page.reload();
  expect(await evaluate(page, 'p1', 'development', 'new_checkout', 'SYN-02307')).toEqual(included);
});

test('search and project/environment switches isolate flags, history and evaluation state', async ({ page, request }) => {
  await open(page);
  await page.getByLabel('Search flags', { exact: true }).fill('CHECKOUT');
  await page.getByRole('button', { name: 'Apply search', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Open flag / })).toHaveCount(1);
  expect((await get<Flag[]>(request, `${scope()}/flags?q=CHECKOUT`)).map(flag => flag.key)).toEqual(['new_checkout']);
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Open flag / })).toHaveCount(3);
  expect(await evaluate(page, 'p1', 'development', 'new_checkout', 'SYN-ALPHA')).toMatchObject({ bucket: 2677, threshold: 5000, revision: 1 });
  await page.getByLabel('Environment', { exact: true }).selectOption('staging');
  await expect(page.getByRole('region', { name: 'Evaluation result', exact: true })).toHaveCount(0);
  await selectFlag(page, 'new_checkout');
  await expect(page.getByText('Current revision 2', { exact: true })).toBeVisible();
  const staging = await get<Detail>(request, `${scope('p1', 'staging')}/flags/new_checkout`);
  expect(staging.history.map(event => [event.revision, event.current.enabled, event.current.rollout_percent])).toEqual([[1, false, 0], [2, true, 25]]);
  await historyMatches(page, staging);
  expect(await evaluate(page, 'p1', 'staging', 'new_checkout', 'SYN-ALPHA')).toMatchObject({ bucket: 2266, threshold: 2500, revision: 2, result: true });
  await page.getByLabel('Project', { exact: true }).selectOption('p2');
  await expect(page.getByRole('button', { name: 'Open flag export_preview', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open flag compact_navigation', exact: true })).toHaveCount(0);
  await page.getByLabel('Environment', { exact: true }).selectOption('development');
  await selectFlag(page, 'new_checkout');
  expect(await evaluate(page, 'p2', 'development', 'new_checkout', 'SYN-ALPHA')).toMatchObject({ bucket: 3043, threshold: 10000, revision: 1, result: true, reason: 'full_rollout' });
  await page.getByLabel('Search flags', { exact: true }).fill('no-matching-fictional-flag');
  await page.getByRole('button', { name: 'Apply search', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Open flag / })).toHaveCount(0);
});

test('project/flag creation, saved-vs-draft evaluation, exact history, no-op and dirty navigation persist', async ({ page, request }) => {
  await open(page);
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  const projectDialog = page.getByRole('dialog', { name: 'Create project', exact: true });
  await projectDialog.getByLabel('Project name', { exact: true }).fill('Browser rollout laboratory');
  await projectDialog.getByRole('textbox', { name: 'Project description', exact: true }).fill('A fictional local flag project.');
  await projectDialog.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(projectDialog).toHaveCount(0);
  const project = (await get<Project[]>(request, '/api/projects')).find(item => item.name === 'Browser rollout laboratory')!;
  await expect(page.getByLabel('Project', { exact: true })).toHaveValue(project.id);
  await page.getByRole('button', { name: 'Create flag', exact: true }).click();
  const createDialog = page.getByRole('dialog', { name: 'Create flag', exact: true });
  await createDialog.getByLabel('Flag key', { exact: true }).fill('new_checkout');
  await createDialog.getByRole('textbox', { name: 'Flag description', exact: true }).fill('Original fictional browser flag.');
  await createDialog.getByLabel('Enabled', { exact: true }).uncheck();
  await createDialog.getByLabel('Rollout percentage', { exact: true }).fill('25');
  const pending = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `${scope(project.id)}/flags`);
  await createDialog.getByRole('button', { name: 'Create flag', exact: true }).click();
  const createdResponse = await pending; expect(createdResponse.status()).toBe(201); const created = await createdResponse.json() as Detail;
  await expect(createDialog).toHaveCount(0);
  expect(created).toMatchObject({ flag: { key: 'new_checkout', enabled: false, rollout_percent: 25, revision: 1 }, history: [{ previous: null, operation: 'created' }] });
  await page.getByLabel('Enabled', { exact: true }).check();
  await page.getByLabel('Rollout percentage', { exact: true }).fill('100');
  await expect(page.getByRole('button', { name: 'Evaluate flag', exact: true })).toBeDisabled();
  expect(await apiEvaluate(request, project.id, 'development', 'new_checkout', 'SYN-ALPHA')).toMatchObject({ enabled: false, rollout_percent: 25, revision: 1, result: false, reason: 'disabled' });
  await page.getByRole('button', { name: 'Discard configuration edits', exact: true }).click();
  await expect(page.getByLabel('Enabled', { exact: true })).not.toBeChecked();
  await expect(page.getByLabel('Rollout percentage', { exact: true })).toHaveValue('25');
  const originalEvaluation = await evaluate(page, project.id, 'development', 'new_checkout', 'SYN-ALPHA');
  await page.getByLabel('Enabled', { exact: true }).check();
  await page.getByLabel('Rollout percentage', { exact: true }).fill('50');
  await page.getByRole('textbox', { name: 'Flag description', exact: true }).fill("Updated literal <script>alert('demo')</script> configuration.");
  const changed = await save(page, project.id, 'new_checkout');
  expect(changed.flag.revision).toBe(2);
  expect(changed.history[1]).toMatchObject({ revision: 2, operation: 'updated', previous: { description: created.flag.description, enabled: false, rollout_percent: 25 }, current: { description: changed.flag.description, enabled: true, rollout_percent: 50 } });
  await historyMatches(page, changed);
  const evaluated = await evaluate(page, project.id, 'development', 'new_checkout', 'SYN-ALPHA');
  expect(evaluated).toMatchObject({ bucket: originalEvaluation.bucket, threshold: 5000, enabled: true, rollout_percent: 50, revision: 2 });
  expect(await save(page, project.id, 'new_checkout')).toEqual(changed);
  await page.getByLabel('Rollout percentage', { exact: true }).fill('80');
  await page.getByLabel('Environment', { exact: true }).selectOption('staging');
  await page.getByRole('dialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByLabel('Environment', { exact: true })).toHaveValue('development');
  await expect(page.getByLabel('Rollout percentage', { exact: true })).toHaveValue('80');
  await page.getByLabel('Environment', { exact: true }).selectOption('staging');
  await page.getByRole('dialog').getByRole('button', { name: 'Discard and switch', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Open flag / })).toHaveCount(0);
  await page.reload();
  await page.getByLabel('Project', { exact: true }).selectOption(project.id);
  await page.getByLabel('Environment', { exact: true }).selectOption('development');
  await selectFlag(page, 'new_checkout');
  await expect(page.getByLabel('Rollout percentage', { exact: true })).toHaveValue('50');
  await expect(page.getByRole('table', { name: 'Configuration history for selected flag', exact: true }).getByRole('row')).toHaveCount(3);
  expect(await get<Detail>(request, `${scope(project.id)}/flags/new_checkout`)).toEqual(changed);
  expect((await get<Detail>(request, `${scope()}/flags/new_checkout`)).flag).toMatchObject({ project_id: 'p1', enabled: true, rollout_percent: 50, revision: 1 });
});

test('revision conflict preserves draft, explicit reload and concurrent writes keep one scoped history event', async ({ page, request }) => {
  const { project, detail } = await fixture(request, 'Revision conflict project');
  await open(page, project.id); await selectFlag(page, 'browser_flag');
  await page.getByRole('textbox', { name: 'Flag description', exact: true }).fill('Unsaved local configuration draft.');
  const path = `${scope(project.id)}/flags/browser_flag`;
  const remote = await request.put(path, { headers, data: { description: 'Remote saved configuration.', enabled: true, rollout_percent: 75, expected_revision: 1 } });
  expect(remote.status()).toBe(200);
  const rejected = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === path);
  await page.getByRole('button', { name: 'Save configuration', exact: true }).click();
  expect((await rejected).status()).toBe(409);
  await expect(page.getByRole('textbox', { name: 'Flag description', exact: true })).toHaveValue('Unsaved local configuration draft.');
  await page.getByText('Compare configurations', { exact: true }).click();
  await expect(page.getByText('Remote saved configuration.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reload latest and discard edits', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Flag description', exact: true })).toHaveValue('Remote saved configuration.');
  const responses = await Promise.all([30, 60].map(rollout_percent => request.put(path, { headers, data: { description: 'Remote saved configuration.', enabled: true, rollout_percent, expected_revision: 2 } })));
  expect(responses.map(response => response.status()).sort()).toEqual([200, 409]);
  const latest = await get<Detail>(request, path);
  expect(latest.flag.revision).toBe(3); expect(latest.history).toHaveLength(3);
  expect(latest.history[1].previous).toEqual({ description: detail.flag.description, enabled: false, rollout_percent: 25 });
  const duplicate = await request.post(`${scope(project.id)}/flags`, { headers, data: { key: 'browser_flag', description: 'Must not replace.', enabled: false, rollout_percent: 0 } });
  expect(duplicate.status()).toBe(409);
  expect(await get<Detail>(request, path)).toEqual(latest);
  expect((await request.get(`${scope(project.id, 'staging')}/flags/browser_flag`)).status()).toBe(404);
  const staleNoOp = await request.put(path, { headers, data: { description: latest.flag.description, enabled: latest.flag.enabled, rollout_percent: latest.flag.rollout_percent, expected_revision: 2 } });
  expect(staleNoOp.status()).toBe(409);
  expect(await get<Detail>(request, path)).toEqual(latest);
});

test('failed flag load/save/evaluation recover without losing configuration drafts', async ({ page, request }) => {
  const { project, detail } = await fixture(request, 'Recovery project');
  await open(page, project.id); await selectFlag(page, 'browser_flag');
  const path = `${scope(project.id)}/flags/browser_flag`;
  await page.route(`**${path}`, async route => { if (route.request().method() === 'PUT') await route.abort('failed'); else await route.continue(); });
  await page.getByRole('textbox', { name: 'Flag description', exact: true }).fill('Draft remains after failed request.');
  await page.getByRole('button', { name: 'Save configuration', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Flag description', exact: true })).toHaveValue('Draft remains after failed request.');
  expect(await get<Detail>(request, path)).toEqual(detail);
  await page.unroute(`**${path}`);
  expect((await save(page, project.id, 'browser_flag')).flag.revision).toBe(2);
  const evaluationPath = `**${scope(project.id)}/evaluate`;
  await page.route(evaluationPath, route => route.abort('failed'));
  await page.getByLabel('Evaluation flag key', { exact: true }).fill('browser_flag');
  await page.getByLabel('Fictional subject ID', { exact: true }).fill('SYN-ALPHA');
  await page.getByRole('button', { name: 'Evaluate flag', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.unroute(evaluationPath);
  expect(await evaluate(page, project.id, 'development', 'browser_flag', 'SYN-ALPHA')).toMatchObject({ revision: 2, reason: 'disabled', result: false });
  const listPattern = '**/api/projects/p1/environments/development/flags';
  await page.route(listPattern, route => route.abort('failed'));
  await page.goto('/');
  await expect(page.getByRole('alert')).toBeVisible();
  await page.unroute(listPattern);
  await page.getByRole('button', { name: 'Retry flags', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Open flag / })).toHaveCount(3);
});
