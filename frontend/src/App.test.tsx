import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { api, detailSchema, flagSchema } from './api';
import type { Detail, Flag, Scope } from './api';
import fixtures from './test-fixtures.json';
const development: Scope = { projectId: 'p1', environment: 'development' };
const staging: Scope = { projectId: 'p1', environment: 'staging' };
const detail = () => detailSchema.parse(structuredClone(fixtures.detail));
const staged = () => detailSchema.parse(structuredClone(fixtures.stagingDetail));
function scoped(scope: Scope, key = 'new_checkout'): Detail {
  if (scope.projectId === 'p1' && scope.environment === 'staging' && key === 'new_checkout') return staged();
  const value = detail(); const fixture = fixtures.flags.find(flag => flag.key === key); if (fixture) value.flag = flagSchema.parse(fixture);
  value.flag = { ...value.flag, project_id: scope.projectId, environment: scope.environment, key };
  value.history = [{ ...value.history[0], id: `${value.flag.id}-history-1`, project_id: scope.projectId, environment: scope.environment, flag_id: value.flag.id, current: { description: value.flag.description, enabled: value.flag.enabled, rollout_percent: value.flag.rollout_percent } }];
  return detailSchema.parse(value);
}
function text(name: string, value: string) { fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } }); }
beforeEach(() => {
  vi.spyOn(api, 'projects').mockResolvedValue(fixtures.projects);
  vi.spyOn(api, 'environments').mockResolvedValue(fixtures.environments as Awaited<ReturnType<typeof api.environments>>);
  vi.spyOn(api, 'flags').mockImplementation(async (scope, query) => scope.projectId === 'p3' ? [] : scope.environment === 'staging' ? [staged().flag] : fixtures.flags.filter(flag => !query || flag.key.includes(query)).map(flag => ({ ...flagSchema.parse(flag), project_id: scope.projectId })));
  vi.spyOn(api, 'detail').mockImplementation(async (scope, key) => scoped(scope, key));
});
afterEach(() => vi.restoreAllMocks());
async function start() { const view = render(<App />); await screen.findByText('Current revision 1'); return view; }
describe('scoped flag workspace', () => {
  it('defaults to the richer p1 development/new_checkout workspace and shows scoped counts', async () => {
    await start(); expect(screen.getByRole('combobox', { name: 'Project' })).toHaveValue('p1'); expect(screen.getByRole('combobox', { name: 'Environment' })).toHaveValue('development'); expect(screen.getByRole('button', { name: 'Open flag new_checkout' })).toHaveAttribute('aria-current', 'true');
    const summary = screen.getByRole('region', { name: 'Flags matching the current search' }); expect([...summary.querySelectorAll('article strong')].map(node => node.textContent)).toEqual(['3', '2', '1']); expect(api.detail).toHaveBeenCalledWith(development, 'new_checkout', expect.any(AbortSignal));
  });
  it('searches literally within scope while retaining the selected configuration', async () => {
    await start(); const user = userEvent.setup(); await user.type(screen.getByRole('searchbox', { name: 'Search flags' }), '  compact_navigation  '); await user.click(screen.getByRole('button', { name: 'Apply search' }));
    await waitFor(() => expect(api.flags).toHaveBeenLastCalledWith(development, 'compact_navigation', expect.any(AbortSignal))); expect(screen.getByText('Current revision 1')).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Open flag compact_navigation' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: 'Open flag search_preview' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search' })); await screen.findByRole('button', { name: 'Open flag search_preview' }); expect(screen.getByRole('searchbox', { name: 'Search flags' })).toHaveValue('');
  });
  it('guards dirty environment switches and keeps the old scope until explicit discard', async () => {
    await start(); text('Flag description', 'Protected development draft'); await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Environment' }), 'staging');
    expect(screen.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument(); expect(screen.getByRole('combobox', { name: 'Environment' })).toHaveValue('development'); await userEvent.click(screen.getByRole('button', { name: 'Keep editing' })); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue('Protected development draft');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Environment' }), 'staging'); await userEvent.click(screen.getByRole('button', { name: 'Discard and switch' })); await screen.findByText('Current revision 2'); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue(staged().flag.description); expect(screen.getByRole('combobox', { name: 'Environment' })).toHaveValue('staging'); expect(api.detail).toHaveBeenLastCalledWith(staging, 'new_checkout', expect.any(AbortSignal));
  });
  it('does not discard a draft when its already-selected flag is clicked', async () => {
    await start(); text('Flag description', 'Still my draft'); await userEvent.click(screen.getByRole('button', { name: 'Open flag new_checkout' })); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue('Still my draft'); expect(screen.getByRole('button', { name: 'Evaluate flag' })).toBeDisabled();
  });
  it('guards switching to another flag and then loads its independent saved configuration', async () => {
    await start(); text('Flag description', 'Protected selected flag'); await userEvent.click(screen.getByRole('button', { name: 'Open flag compact_navigation' })); await userEvent.click(screen.getByRole('button', { name: 'Discard and switch' })); await waitFor(() => expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue(fixtures.flags[0].description)); expect(screen.getByRole('checkbox', { name: 'Enabled' })).not.toBeChecked(); expect(screen.getByRole('textbox', { name: 'Rollout percentage' })).toHaveValue('100');
  });
  it('ignores an old detail response after switching environments', async () => {
    let resolve!: (value: Detail) => void; vi.mocked(api.detail).mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValueOnce(staged()); render(<App />); await screen.findByRole('button', { name: 'Open flag new_checkout' }); await waitFor(() => expect(api.detail).toHaveBeenCalledOnce()); const firstSignal = vi.mocked(api.detail).mock.calls[0][2];
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Environment' }), 'staging'); await screen.findByText('Current revision 2'); expect(firstSignal?.aborted).toBe(true); await act(async () => resolve(detail())); expect(screen.queryByText('Current revision 1')).not.toBeInTheDocument(); expect(screen.getByRole('textbox', { name: 'Rollout percentage' })).toHaveValue('25');
  });
  it('ignores an old filtered list after a scope switch', async () => {
    let resolve!: (value: Flag[]) => void; const original = vi.mocked(api.flags).getMockImplementation()!; vi.mocked(api.flags).mockImplementation((scope, query, signal) => query === 'waiting' ? new Promise(done => { resolve = done; }) : original(scope, query, signal)); await start(); await userEvent.type(screen.getByRole('searchbox', { name: 'Search flags' }), 'waiting'); await userEvent.click(screen.getByRole('button', { name: 'Apply search' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Environment' }), 'staging'); await screen.findByText('Current revision 2'); await act(async () => resolve(fixtures.flags.map(flag => flagSchema.parse(flag)))); expect(screen.queryByRole('button', { name: 'Open flag compact_navigation' })).not.toBeInTheDocument(); expect(screen.getByRole('searchbox', { name: 'Search flags' })).toHaveValue('');
  });
  it('creates an independent project and enters its empty development scope', async () => {
    vi.spyOn(api, 'createProject').mockResolvedValue({ ...fixtures.projects[0], id: 'p3', name: 'New fictional project' }); await start(); await userEvent.click(screen.getByRole('button', { name: 'Create project' })); const dialog = screen.getByRole('dialog', { name: 'Create project' }); text('Project name', 'New fictional project'); await userEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    await screen.findByText('No flags match this scope and search.'); expect(screen.getByRole('combobox', { name: 'Project' })).toHaveValue('p3'); expect(screen.getByRole('combobox', { name: 'Environment' })).toHaveValue('development'); expect(screen.queryByText('Current revision 1')).not.toBeInTheDocument(); expect(api.flags).toHaveBeenLastCalledWith({ projectId: 'p3', environment: 'development' }, '', expect.any(AbortSignal));
  });
  it('creates a flag and opens its persisted detail', async () => {
    const next = scoped(development, 'audit_preview'); next.flag.id = 'f-new'; next.history[0].flag_id = 'f-new'; vi.spyOn(api, 'createFlag').mockResolvedValue(next); vi.mocked(api.detail).mockImplementation(async (scope, key) => key === 'audit_preview' ? next : scoped(scope, key)); await start(); await userEvent.click(screen.getByRole('button', { name: 'Create flag' })); const dialog = screen.getByRole('dialog', { name: 'Create flag' }); within(dialog).getByRole('textbox', { name: 'Flag key' }).focus(); fireEvent.change(within(dialog).getByRole('textbox', { name: 'Flag key' }), { target: { value: 'audit_preview' } }); await userEvent.click(within(dialog).getByRole('button', { name: 'Create flag' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Evaluation flag key' })).toHaveValue('audit_preview')); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(api.detail).toHaveBeenLastCalledWith(development, 'audit_preview', expect.any(AbortSignal));
  });
  it('protects dirty creation dialogs from Escape and supports explicit close', async () => {
    await start(); await userEvent.click(screen.getByRole('button', { name: 'Create project' })); const dialog = screen.getByRole('dialog', { name: 'Create project' }); text('Project name', 'Unsaved new project'); fireEvent(dialog, new Event('cancel', { bubbles: false, cancelable: true })); expect(dialog).toHaveAttribute('open'); expect(screen.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' })); expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Unsaved new project'); await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); await userEvent.click(screen.getByRole('button', { name: 'Discard and close' })); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('recovers workspace bootstrap and list failures with explicit retry controls', async () => {
    vi.mocked(api.projects).mockRejectedValueOnce(new Error('Workspace unavailable')).mockResolvedValue(fixtures.projects); vi.mocked(api.flags).mockRejectedValueOnce(new Error('Flags unavailable')).mockResolvedValue(fixtures.flags.map(flag => flagSchema.parse(flag))); render(<App />);
    await screen.findByText('Workspace unavailable'); await userEvent.click(screen.getByRole('button', { name: 'Retry workspace' })); await screen.findByText('Flags unavailable'); await userEvent.click(screen.getByRole('button', { name: 'Retry flags' })); expect(await screen.findByText('Current revision 1')).toBeInTheDocument();
  });
});
