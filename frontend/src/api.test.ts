import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, configSchema, detailSchema, environmentsSchema, evaluationSchema, FlagError, flagSchema, keyPattern, messageFor, subjectPattern } from './api';
import type { Config, Detail, Scope } from './api';
import fixtures from './test-fixtures.json';

const scope: Scope = { projectId: 'p1', environment: 'development' };
const config: Config = { description: 'A fictional change.', enabled: true, rollout_percent: 75 };
const detail = () => detailSchema.parse(structuredClone(fixtures.detail));
const staging = () => detailSchema.parse(structuredClone(fixtures.stagingDetail));
function respond(body: unknown, status = 200) {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}
function updated(): Detail {
  const next = detail(); const previous = { description: next.flag.description, enabled: next.flag.enabled, rollout_percent: next.flag.rollout_percent };
  next.flag = { ...next.flag, ...config, revision: 2 };
  next.history.push({ ...next.history[0], id: 'unit-update-event', revision: 2, operation: 'updated', previous, current: config });
  return next;
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
afterEach(() => vi.unstubAllGlobals());

describe('real seeded response contracts', () => {
  it('accepts distinct saved environments and their complete configuration histories', () => {
    expect(environmentsSchema.parse(fixtures.environments).map(item => item.id)).toEqual(['development', 'staging']);
    expect(detail().flag).toMatchObject({ project_id: 'p1', environment: 'development', key: 'new_checkout', enabled: true, rollout_percent: 50, revision: 1 });
    expect(staging().flag).toMatchObject({ environment: 'staging', enabled: true, rollout_percent: 25, revision: 2 });
    expect(staging().history[1].previous).toMatchObject({ enabled: false, rollout_percent: 0 });
  });

  it('rejects case, spaces and trailing line terminators in canonical identifiers', () => {
    for (const key of ['New_checkout', ' new_checkout', 'new_checkout ', 'new-checkout', 'new_checkout\n', 'new_checkout\r', 'new_checkout\u2028', 'a'.repeat(65)]) {
      expect(keyPattern.test(key)).toBe(false);
      expect(flagSchema.safeParse({ ...detail().flag, key }).success).toBe(false);
    }
    for (const subject of ['syn-ALPHA', 'SYN-', ' SYN-ALPHA', 'SYN-ALPHA ', 'SYN-ALPHA\n', 'SYN-ALPHA\r', 'SYN-ALPHA\u2028', `SYN-${'A'.repeat(25)}`]) {
      expect(subjectPattern.test(subject)).toBe(false);
      expect(evaluationSchema.safeParse({ ...fixtures.evaluations.included, subject_id: subject }).success).toBe(false);
    }
  });

  it('requires strict booleans, whole percentages and bounded revisions', () => {
    for (const rollout_percent of [-1, 101, 0.5, '50', true]) expect(configSchema.safeParse({ ...config, rollout_percent }).success).toBe(false);
    for (const enabled of [0, 1, 'true']) expect(configSchema.safeParse({ ...config, enabled }).success).toBe(false);
    for (const revision of [0, 501, 1.5, '1', true]) expect(flagSchema.safeParse({ ...detail().flag, revision }).success).toBe(false);
  });

  it('rejects cross-scope history, missing revisions and duplicate event identifiers', () => {
    const foreign = staging(); foreign.history[1].environment = 'development';
    expect(detailSchema.safeParse(foreign).success).toBe(false);
    const missing = staging(); missing.history.shift();
    expect(detailSchema.safeParse(missing).success).toBe(false);
    const duplicate = staging(); duplicate.history[1].id = duplicate.history[0].id;
    expect(detailSchema.safeParse(duplicate).success).toBe(false);
  });

  it('rejects broken configuration lineage, no-op audit events and mismatched current snapshots', () => {
    const lineage = staging(); lineage.history[1].previous!.rollout_percent = 99;
    expect(detailSchema.safeParse(lineage).success).toBe(false);
    const noOp = staging(); noOp.history[1].current = noOp.history[1].previous!;
    expect(detailSchema.safeParse(noOp).success).toBe(false);
    const stale = detail(); stale.flag.rollout_percent = 51;
    expect(detailSchema.safeParse(stale).success).toBe(false);
  });

  it('accepts real 4999/5000 boundaries and all safe-default precedence cases', () => {
    for (const [reason, fixture] of Object.entries(fixtures.evaluations)) expect(evaluationSchema.parse(fixture).reason).toBe(reason);
    expect(fixtures.evaluations.included).toMatchObject({ bucket: 4999, threshold: 5000, result: true, subject_id: 'SYN-02307' });
    expect(fixtures.evaluations.excluded).toMatchObject({ bucket: 5000, threshold: 5000, result: false, subject_id: 'SYN-07275' });
    expect(fixtures.evaluations.missing).toMatchObject({ result: false, enabled: null, rollout_percent: null, threshold: null, revision: null });
  });

  it('rejects contradictory evaluation results, thresholds, precedence and algorithms', () => {
    const included = fixtures.evaluations.included;
    for (const replacement of [{ result: false }, { threshold: 4999 }, { reason: 'full_rollout' }, { algorithm: 'random' }, { bucket: 10000 }, { bucket: -1 }]) {
      expect(evaluationSchema.safeParse({ ...included, ...replacement }).success).toBe(false);
    }
    expect(evaluationSchema.safeParse({ ...fixtures.evaluations.disabled, reason: 'full_rollout', result: true }).success).toBe(false);
    expect(evaluationSchema.safeParse({ ...fixtures.evaluations.missing, revision: 1 }).success).toBe(false);
  });
});

describe('typed HTTP scope and concurrency boundaries', () => {
  it('loads real projects, environments and filtered flags with abort signals', async () => {
    const signal = new AbortController().signal;
    respond(fixtures.projects); respond(fixtures.environments); respond(fixtures.flags); respond(fixtures.detail);
    expect(await api.projects(signal)).toEqual(fixtures.projects);
    expect(await api.environments(signal)).toEqual(fixtures.environments);
    expect(await api.flags(scope, 'checkout & enabled=true', signal)).toEqual(fixtures.flags);
    expect(await api.detail(scope, 'new_checkout', signal)).toEqual(fixtures.detail);
    expect(fetch).toHaveBeenNthCalledWith(3, '/api/projects/p1/environments/development/flags?q=checkout+%26+enabled%3Dtrue', expect.objectContaining({ signal }));
    expect(fetch).toHaveBeenNthCalledWith(4, '/api/projects/p1/environments/development/flags/new_checkout', expect.objectContaining({ signal }));
  });

  it('sends project/flag creation and revision-checked updates with mutation headers', async () => {
    respond(fixtures.projects[0], 201); respond(fixtures.detail, 201); respond(updated());
    await api.createProject({ name: 'Synthetic project', description: 'Local fixture.' });
    await api.createFlag(scope, { key: 'new_checkout', ...config });
    expect(await api.update(scope, detail().flag, config)).toEqual(updated());
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/projects', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Synthetic project', description: 'Local fixture.' }) }));
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/projects/p1/environments/development/flags', expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Project100' } }));
    expect(fetch).toHaveBeenNthCalledWith(3, '/api/projects/p1/environments/development/flags/new_checkout', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ ...config, expected_revision: 1 }) }));
  });

  it('refuses to write a flag from a different project or environment', async () => {
    await expect(api.update(scope, staging().flag, config)).rejects.toThrow();
    await expect(api.update({ ...scope, projectId: 'p2' }, detail().flag, config)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects cross-scope responses and duplicate scoped keys before exposing them', async () => {
    respond(fixtures.stagingDetail);
    await expect(api.detail(scope, 'new_checkout')).rejects.toThrow('unexpected data');
    respond([detail().flag, { ...detail().flag, id: 'another-id' }]);
    await expect(api.flags(scope)).rejects.toThrow('unexpected data');
    respond([staging().flag]);
    await expect(api.flags(scope)).rejects.toThrow('unexpected data');
  });

  it('rejects an impossible successful revision jump or identifier replacement', async () => {
    const next = updated(); next.flag.id = 'replacement-id'; next.history.forEach(event => { event.flag_id = 'replacement-id'; });
    respond(next);
    await expect(api.update(scope, detail().flag, config)).rejects.toThrow('unexpected data');
    const oldest = { ...staging().flag, revision: 4 };
    respond(fixtures.stagingDetail);
    await expect(api.update({ ...scope, environment: 'staging' }, oldest, config)).rejects.toThrow('unexpected data');
  });

  it('retains a validated latest snapshot on stale-update and duplicate-key conflicts', async () => {
    respond({ detail: 'Configuration changed.', latest: updated() }, 409);
    const failure: unknown = await api.update(scope, detail().flag, config).then(() => null, error => error);
    expect(failure).toBeInstanceOf(FlagError);
    expect(failure).toMatchObject({ status: 409, latest: updated() });
    respond({ detail: 'Key already exists.', latest: fixtures.detail }, 409);
    await expect(api.createFlag(scope, { key: 'new_checkout', ...config })).rejects.toMatchObject({ status: 409, latest: fixtures.detail });
  });

  it('rejects missing, cross-environment and replacement-identity conflict snapshots', async () => {
    const replacement = detail(); replacement.flag.id = 'foreign-id'; replacement.history[0].flag_id = 'foreign-id';
    for (const body of [{ detail: 'Conflict' }, { detail: 'Conflict', latest: fixtures.stagingDetail }, { detail: 'Conflict', latest: replacement }]) {
      respond(body, 409);
      await expect(api.update(scope, detail().flag, config)).rejects.toThrow('unexpected conflict data');
    }
  });

  it('evaluates only the requested saved scope, key and fictional subject', async () => {
    const input = { flag_key: 'new_checkout', subject_id: 'SYN-02307' }; const signal = new AbortController().signal;
    respond(fixtures.evaluations.included);
    expect(await api.evaluate(scope, input, signal)).toEqual(fixtures.evaluations.included);
    expect(fetch).toHaveBeenCalledWith('/api/projects/p1/environments/development/evaluate', expect.objectContaining({ method: 'POST', body: JSON.stringify(input), signal }));
    respond(fixtures.evaluations.excluded);
    await expect(api.evaluate(scope, input)).rejects.toThrow('unexpected data');
    respond(fixtures.evaluations.included);
    await expect(api.evaluate({ ...scope, environment: 'staging' }, input)).rejects.toThrow('unexpected data');
  });

  it('escapes path identifiers and handles malformed validation/server/network failures', async () => {
    respond([], 200);
    await api.flags({ ...scope, projectId: 'other/id' });
    expect(fetch).toHaveBeenCalledWith('/api/projects/other%2Fid/environments/development/flags', expect.anything());
    respond({ detail: [{ msg: 'Invalid value' }] }, 422);
    await expect(api.createFlag(scope, { key: 'new_checkout', ...config })).rejects.toThrow('supported field formats');
    vi.mocked(fetch).mockResolvedValueOnce(new Response('invalid JSON', { status: 500 }));
    await expect(api.projects()).rejects.toThrow('could not complete this request (500)');
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Network unavailable'));
    await expect(api.projects()).rejects.toThrow('Network unavailable');
    expect(messageFor(null)).toContain('draft is unchanged');
  });
});
