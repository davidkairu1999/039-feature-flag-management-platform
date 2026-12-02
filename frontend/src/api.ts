import { z } from 'zod';
const id = z.string().min(1); const timestamp = z.iso.datetime({ offset: true });
// A true end assertion rejects final line terminators, which JavaScript's $ can accept.
export const keyPattern = /^[a-z][a-z0-9_]{0,63}(?![\s\S])/;
export const subjectPattern = /^SYN-[A-Z0-9-]{1,24}(?![\s\S])/;
export const environmentSchema = z.enum(['development', 'staging']);
export type Environment = z.infer<typeof environmentSchema>;
const keySchema = z.string().regex(keyPattern); const percent = z.number().int().min(0).max(100); const revision = z.number().int().min(1).max(500);
export const projectSchema = z.object({ id, name: z.string().min(1).max(80), description: z.string().max(240), created_at: timestamp });
export const environmentsSchema = z.array(z.object({ id: environmentSchema, name: z.string().min(1) })).refine(items => items.length === 2 && new Set(items.map(item => item.id)).size === 2);
export const configSchema = z.object({ description: z.string().max(1000), enabled: z.boolean(), rollout_percent: percent });
export const flagSchema = configSchema.extend({ id, project_id: id, environment: environmentSchema, key: keySchema, revision, created_at: timestamp, updated_at: timestamp });
const historySchema = z.object({ id, project_id: id, environment: environmentSchema, flag_id: id, revision, operation: z.enum(['created', 'updated']), previous: configSchema.nullable(), current: configSchema, created_at: timestamp });
export type Config = z.infer<typeof configSchema>;
const equalConfig = (a: Config, b: Config) => a.description === b.description && a.enabled === b.enabled && a.rollout_percent === b.rollout_percent;
export const detailSchema = z.object({ flag: flagSchema, history: z.array(historySchema).min(1).max(500) }).refine(({ flag, history }) => history.length === flag.revision && new Set(history.map(item => item.id)).size === history.length && history.every((item, index) => item.project_id === flag.project_id && item.environment === flag.environment && item.flag_id === flag.id && item.revision === index + 1 && (index === 0 ? item.operation === 'created' && item.previous === null : item.operation === 'updated' && item.previous !== null && equalConfig(item.previous, history[index - 1].current) && !equalConfig(item.previous, item.current))) && equalConfig(history[history.length - 1].current, flag), 'Configuration history must match its scope, revision and saved configuration.');
export const evaluationSchema = z.object({ project_id: id, environment: environmentSchema, flag_key: keySchema, subject_id: z.string().regex(subjectPattern), result: z.boolean(), reason: z.enum(['missing', 'disabled', 'zero_rollout', 'full_rollout', 'included', 'excluded']), enabled: z.boolean().nullable(), rollout_percent: percent.nullable(), revision: revision.nullable(), bucket: z.number().int().min(0).max(9999), threshold: z.number().int().min(0).max(10000).nullable(), algorithm: z.literal('sha256-json-v1') }).refine(value => {
  if (value.reason === 'missing') return !value.result && value.enabled === null && value.rollout_percent === null && value.revision === null && value.threshold === null;
  if (value.enabled === null || value.rollout_percent === null || value.revision === null || value.threshold !== value.rollout_percent * 100) return false;
  const reason = !value.enabled ? 'disabled' : value.rollout_percent === 0 ? 'zero_rollout' : value.rollout_percent === 100 ? 'full_rollout' : value.bucket < value.threshold ? 'included' : 'excluded';
  return value.reason === reason && value.result === (reason === 'full_rollout' || reason === 'included');
}, 'Evaluation result, precedence and rollout boundary must agree.');
export type Project = z.infer<typeof projectSchema>; export type Flag = z.infer<typeof flagSchema>; export type Detail = z.infer<typeof detailSchema>; export type Evaluation = z.infer<typeof evaluationSchema>; export type EnvironmentOption = z.infer<typeof environmentsSchema>[number];
export type Scope = { projectId: string; environment: Environment };
export class FlagError extends Error { constructor(message: string, public status: number, public latest?: Detail) { super(message); this.name = 'FlagError'; } }
const sameScope = (flag: Flag, scope: Scope) => flag.project_id === scope.projectId && flag.environment === scope.environment;
async function request<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}, expected?: Scope & { key: string; flagId?: string }): Promise<T> {
  const response = await fetch(`/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Project100', ...options.headers } });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 409 && expected) {
      const parsed = z.object({ detail: z.string(), latest: detailSchema }).safeParse(body);
      if (!parsed.success || !sameScope(parsed.data.latest.flag, expected) || parsed.data.latest.flag.key !== expected.key || expected.flagId !== undefined && parsed.data.latest.flag.id !== expected.flagId) throw new Error('The server returned unexpected conflict data. Your draft is unchanged.');
      throw new FlagError(parsed.data.detail, 409, parsed.data.latest);
    }
    const detail = typeof body === 'object' && body !== null && 'detail' in body ? body.detail : null;
    throw new FlagError(typeof detail === 'string' ? detail : Array.isArray(detail) ? 'Check the supported field formats and limits, then try again.' : `The server could not complete this request (${response.status}). Please retry.`, response.status);
  }
  const body: unknown = await response.json(); const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error('The server returned unexpected data. Please retry.');
  return parsed.data;
}
const encoded = encodeURIComponent;
const base = (scope: Scope) => `/projects/${encoded(scope.projectId)}/environments/${scope.environment}`;
const scopedDetail = (scope: Scope, key: string) => detailSchema.refine(value => sameScope(value.flag, scope) && value.flag.key === key);
export const api = {
  projects: (signal?: AbortSignal) => request('/projects', z.array(projectSchema), { signal }),
  environments: (signal?: AbortSignal) => request('/environments', environmentsSchema, { signal }),
  createProject: (input: { name: string; description: string }) => request('/projects', projectSchema, { method: 'POST', body: JSON.stringify(input) }),
  flags: (scope: Scope, q = '', signal?: AbortSignal) => request(`${base(scope)}/flags${q ? `?${new URLSearchParams({ q })}` : ''}`, z.array(flagSchema).max(200).refine(items => items.every(flag => sameScope(flag, scope)) && new Set(items.map(flag => flag.id)).size === items.length && new Set(items.map(flag => flag.key)).size === items.length), { signal }),
  detail: (scope: Scope, key: string, signal?: AbortSignal) => request(`${base(scope)}/flags/${encoded(key)}`, scopedDetail(scope, key), { signal }),
  createFlag: (scope: Scope, input: Config & { key: string }) => request(`${base(scope)}/flags`, scopedDetail(scope, input.key).refine(value => value.flag.revision === 1), { method: 'POST', body: JSON.stringify(input) }, { ...scope, key: input.key }),
  update: async (scope: Scope, flag: Flag, input: Config) => {
    if (!sameScope(flag, scope)) throw new Error('The selected flag does not belong to this project and environment. Reload the selected scope before saving.');
    return request(`${base(scope)}/flags/${encoded(flag.key)}`, scopedDetail(scope, flag.key).refine(value => value.flag.id === flag.id && (value.flag.revision === flag.revision || value.flag.revision === flag.revision + 1)), { method: 'PUT', body: JSON.stringify({ ...input, expected_revision: flag.revision }) }, { ...scope, key: flag.key, flagId: flag.id });
  },
  evaluate: (scope: Scope, input: { flag_key: string; subject_id: string }, signal?: AbortSignal) => request(`${base(scope)}/evaluate`, evaluationSchema.refine(value => value.project_id === scope.projectId && value.environment === scope.environment && value.flag_key === input.flag_key && value.subject_id === input.subject_id), { method: 'POST', body: JSON.stringify(input), signal }),
};
export const messageFor = (error: unknown) => error instanceof Error ? error.message : 'Unable to reach the server. Your draft is unchanged.';
