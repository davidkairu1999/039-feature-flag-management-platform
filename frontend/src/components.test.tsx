import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, detailSchema, evaluationSchema, FlagError } from './api';
import type { Config, Detail, Evaluation, Scope } from './api';
import fixtures from './test-fixtures.json';
import { CreateFlag, CreateProject } from './CreateForms';
import EvaluationPanel from './EvaluationPanel';
import FlagWorkspace from './FlagWorkspace';
import { rolloutNumber } from './format';
const scope: Scope = { projectId: 'p1', environment: 'development' };
const detail = () => detailSchema.parse(structuredClone(fixtures.detail));
const callbacks = () => ({ onBusyChange: vi.fn(), onDirtyChange: vi.fn() });
function changed(config: Partial<Config>): Detail {
  const value = detail(); const previous = { description: value.flag.description, enabled: value.flag.enabled, rollout_percent: value.flag.rollout_percent }; const current = { ...previous, ...config };
  value.flag = { ...value.flag, ...current, revision: 2 }; value.history.push({ ...value.history[0], id: 'f1-history-2', revision: 2, operation: 'updated', previous, current }); return detailSchema.parse(value);
}
function input(name: string, value: string) { fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } }); }
async function workspace() { vi.spyOn(api, 'detail').mockResolvedValue(detail()); const props = { ...callbacks(), onChanged: vi.fn() }; const view = render(<FlagWorkspace scope={scope} flagKey="new_checkout" {...props} />); await screen.findByText('Current revision 1'); return { ...view, props }; }
afterEach(() => vi.restoreAllMocks());

describe('whole rollout values', () => {
  it('accepts boundary integers and rejects fractions, syntax coercion, padding and trailing line terminators', () => {
    for (const value of ['0', '1', '50', '100']) expect(rolloutNumber(value)).toBe(Number(value));
    for (const value of ['', ' 50', '50 ', '01', '1.0', '1e2', '+1', '-1', '101', 'NaN', '50\n', '50\r', '50\u2028']) expect(() => rolloutNumber(value)).toThrow('whole rollout percentage');
  });
});
describe('creation forms', () => {
  it('creates a project with a trimmed name and literal description', async () => {
    vi.spyOn(api, 'createProject').mockResolvedValue(fixtures.projects[0]); const onSaved = vi.fn(); render(<CreateProject {...callbacks()} onCancel={vi.fn()} onSaved={onSaved} />);
    input('Project name', '  Fictional project  '); input('Project description', '<script>literal()</script>\n context'); await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(api.createProject).toHaveBeenCalledWith({ name: 'Fictional project', description: '<script>literal()</script>\n context' }); expect(onSaved).toHaveBeenCalledWith(fixtures.projects[0]);
  });
  it('retains project drafts on failed creation and allows retry', async () => {
    vi.spyOn(api, 'createProject').mockRejectedValueOnce(new Error('Temporary failure')).mockResolvedValue(fixtures.projects[0]); const props = { ...callbacks(), onCancel: vi.fn(), onSaved: vi.fn() }; render(<CreateProject {...props} />);
    input('Project name', 'Retained project'); await userEvent.click(screen.getByRole('button', { name: 'Create project' })); expect(await screen.findByRole('alert')).toHaveTextContent('Temporary failure'); expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Retained project'); await userEvent.click(screen.getByRole('button', { name: 'Create project' })); expect(props.onSaved).toHaveBeenCalledOnce();
  });
  it('creates a flag in its captured scope with an exact integer percentage', async () => {
    vi.spyOn(api, 'createFlag').mockResolvedValue(detail()); const props = { ...callbacks(), onSaved: vi.fn(), onExisting: vi.fn(), onCancel: vi.fn() }; render(<CreateFlag scope={scope} {...props} />);
    input('Flag key', 'new_checkout'); input('Flag description', 'Preserved\nplain text'); input('Rollout percentage', '50'); await userEvent.click(screen.getByRole('checkbox', { name: 'Enabled' })); await userEvent.click(screen.getByRole('button', { name: 'Create flag' }));
    expect(api.createFlag).toHaveBeenCalledWith(scope, { key: 'new_checkout', description: 'Preserved\nplain text', enabled: true, rollout_percent: 50 }); expect(props.onSaved).toHaveBeenCalledWith(detail());
  });
  it('rejects invalid canonical keys and fractional rollout without an API call', async () => {
    vi.spyOn(api, 'createFlag'); render(<CreateFlag scope={scope} {...callbacks()} onSaved={vi.fn()} onExisting={vi.fn()} onCancel={vi.fn()} />);
    input('Flag key', 'Uppercase_Key'); await userEvent.click(screen.getByRole('button', { name: 'Create flag' })); expect(await screen.findByRole('alert')).toHaveTextContent('lowercase');
    input('Flag key', 'valid_key'); input('Rollout percentage', '1.5'); await userEvent.click(screen.getByRole('button', { name: 'Create flag' })); expect(screen.getByRole('alert')).toHaveTextContent('whole rollout percentage'); expect(api.createFlag).not.toHaveBeenCalled();
  });
  it('preserves a duplicate-key draft until explicit open-existing action', async () => {
    vi.spyOn(api, 'createFlag').mockRejectedValue(new FlagError('Key already exists', 409, detail())); const existing = vi.fn(); render(<CreateFlag scope={scope} {...callbacks()} onSaved={vi.fn()} onExisting={existing} onCancel={vi.fn()} />);
    input('Flag key', 'new_checkout'); input('Flag description', 'Keep draft'); await userEvent.click(screen.getByRole('button', { name: 'Create flag' })); await screen.findByText('Key already exists'); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue('Keep draft'); expect(existing).not.toHaveBeenCalled(); await userEvent.click(screen.getByRole('button', { name: 'Discard draft and open existing flag' })); expect(existing).toHaveBeenCalledWith('new_checkout');
  });
});
describe('revision-aware configuration', () => {
  it('retains dirty values, disables evaluation and refresh, and discards explicitly', async () => {
    await workspace(); input('Flag description', 'Unsaved configuration'); expect(screen.getByRole('button', { name: 'Evaluate flag' })).toBeDisabled(); expect(screen.getByRole('button', { name: 'Refresh flag' })).toBeDisabled(); expect(screen.getByText('Save or discard configuration edits before evaluating saved configuration.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Discard configuration edits' })); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue(detail().flag.description); expect(screen.getByRole('button', { name: 'Evaluate flag' })).toBeEnabled();
  });
  it('saves against the displayed revision and renders exact snapshot history', async () => {
    const next = changed({ enabled: false, rollout_percent: 25 }); vi.spyOn(api, 'update').mockResolvedValue(next); const view = await workspace(); await userEvent.click(screen.getByRole('checkbox', { name: 'Enabled' })); input('Rollout percentage', '25'); await userEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(api.update).toHaveBeenCalledWith(scope, detail().flag, { description: detail().flag.description, enabled: false, rollout_percent: 25 }); expect(await screen.findByText('Current revision 2')).toBeInTheDocument(); const rows = within(screen.getByRole('table', { name: 'Configuration history for selected flag' })).getAllByRole('row'); expect(rows).toHaveLength(3); expect(rows[1]).toHaveTextContent('Yes'); expect(rows[1]).toHaveTextContent('50%'); expect(rows[2]).toHaveTextContent('No'); expect(rows[2]).toHaveTextContent('25%'); expect(view.props.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it('reports no new history for a server-confirmed current configuration', async () => {
    vi.spyOn(api, 'update').mockResolvedValue(detail()); await workspace(); await userEvent.click(screen.getByRole('button', { name: 'Save configuration' })); expect(await screen.findByText('No change. Revision 1 and configuration history are unchanged.')).toBeInTheDocument(); expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2);
  });
  it('retains a failed save draft and retries with the same base', async () => {
    vi.spyOn(api, 'update').mockRejectedValueOnce(new Error('Save unavailable')).mockResolvedValue(changed({ description: 'Retained text' })); await workspace(); input('Flag description', 'Retained text'); await userEvent.click(screen.getByRole('button', { name: 'Save configuration' })); expect(await screen.findByRole('alert')).toHaveTextContent('Save unavailable'); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue('Retained text'); await userEvent.click(screen.getByRole('button', { name: 'Save configuration' })); expect(api.update).toHaveBeenNthCalledWith(2, scope, detail().flag, expect.objectContaining({ description: 'Retained text' })); await screen.findByText('Current revision 2');
  });
  it('preserves a stale draft until latest configuration is compared and explicitly loaded', async () => {
    const latest = changed({ description: 'Other client saved description', rollout_percent: 40 }); vi.spyOn(api, 'update').mockRejectedValue(new FlagError('Review the latest revision', 409, latest)); await workspace(); input('Flag description', 'My retained draft'); await userEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await screen.findByText('This configuration changed in another client.'); expect(screen.getByText('Current revision 1')).toBeInTheDocument(); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue('My retained draft'); expect(screen.getByRole('button', { name: 'Save configuration' })).toBeDisabled(); await userEvent.click(screen.getByText('Compare configurations')); expect(screen.getByRole('region', { name: 'Your configuration draft' })).toHaveTextContent('My retained draft'); expect(screen.getByRole('region', { name: 'Latest saved configuration' })).toHaveTextContent('Other client saved description');
    await userEvent.click(screen.getByRole('button', { name: 'Reload latest and discard edits' })); expect(screen.getByText('Current revision 2')).toBeInTheDocument(); expect(screen.getByRole('textbox', { name: 'Flag description' })).toHaveValue('Other client saved description'); expect(screen.getByRole('textbox', { name: 'Rollout percentage' })).toHaveValue('40');
  });
  it('reports invalid percentage before sending a write', async () => {
    vi.spyOn(api, 'update'); await workspace(); input('Rollout percentage', '101'); await userEvent.click(screen.getByRole('button', { name: 'Save configuration' })); expect(await screen.findByRole('alert')).toHaveTextContent('whole rollout percentage'); expect(api.update).not.toHaveBeenCalled();
  });
  it('retries detail loading and aborts reads when the selected editor unmounts', async () => {
    const spy = vi.spyOn(api, 'detail').mockRejectedValueOnce(new Error('Detail unavailable')).mockResolvedValue(detail()); const view = render(<FlagWorkspace scope={scope} flagKey="new_checkout" {...callbacks()} onChanged={vi.fn()} />); await screen.findByText('Detail unavailable'); await userEvent.click(screen.getByRole('button', { name: 'Retry flag' })); await screen.findByText('Current revision 1'); expect(spy.mock.calls[0][2]?.aborted).toBe(true); view.unmount(); expect(spy.mock.calls[1][2]?.aborted).toBe(true);
  });
});
describe('saved-configuration evaluations', () => {
  function panel(dirty = false) { return render(<EvaluationPanel scope={scope} selectedKey="new_checkout" savedRevision={1} dirty={dirty} />); }
  it('shows the real boundary fixtures as included4999 and excluded5000', async () => {
    vi.spyOn(api, 'evaluate').mockResolvedValueOnce(evaluationSchema.parse(fixtures.evaluations.included)).mockResolvedValueOnce(evaluationSchema.parse(fixtures.evaluations.excluded)); panel(); input('Fictional subject ID', 'SYN-02307'); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' }));
    expect(await screen.findByRole('region', { name: 'Evaluation result' })).toHaveTextContent('4999'); expect(screen.getByText('True · feature enabled')).toBeInTheDocument(); expect(api.evaluate).toHaveBeenLastCalledWith(scope, { flag_key: 'new_checkout', subject_id: 'SYN-02307' }, expect.any(AbortSignal));
    input('Fictional subject ID', 'SYN-07275'); expect(screen.queryByRole('region', { name: 'Evaluation result' })).not.toBeInTheDocument(); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); expect(await screen.findByText('False · feature disabled')).toBeInTheDocument(); expect(screen.getByRole('region', { name: 'Evaluation result' })).toHaveTextContent('Excluded');
  });
  it('supports a valid missing flag with null configuration and an explicit false result', async () => {
    vi.spyOn(api, 'evaluate').mockResolvedValue(evaluationSchema.parse(fixtures.evaluations.missing)); panel(); input('Evaluation flag key', 'missing_demo'); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); expect(await screen.findByText('False · feature disabled')).toBeInTheDocument(); expect(screen.getByText('Not configured')).toBeInTheDocument(); expect(screen.getByRole('region', { name: 'Evaluation result' })).toHaveTextContent('safely returns false');
  });
  it('validates canonical subject and key instead of silently normalizing them', async () => {
    vi.spyOn(api, 'evaluate'); panel(); input('Fictional subject ID', 'real-person'); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); expect(await screen.findByRole('alert')).toHaveTextContent('fictional subject'); input('Fictional subject ID', 'SYN-ALPHA'); input('Evaluation flag key', ' New_Checkout'); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); expect(api.evaluate).not.toHaveBeenCalled();
  });
  it('clears results when edits become dirty or a new configuration revision is saved', async () => {
    vi.spyOn(api, 'evaluate').mockResolvedValue(evaluationSchema.parse(fixtures.evaluations.included)); const view = panel(); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); await screen.findByRole('region', { name: 'Evaluation result' });
    view.rerender(<EvaluationPanel scope={scope} selectedKey="new_checkout" savedRevision={1} dirty />); expect(screen.queryByRole('region', { name: 'Evaluation result' })).not.toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Evaluate flag' })).toBeDisabled();
    view.rerender(<EvaluationPanel scope={scope} selectedKey="new_checkout" savedRevision={2} dirty={false} />); expect(screen.queryByRole('region', { name: 'Evaluation result' })).not.toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Evaluate flag' })).toBeEnabled();
  });
  it('ignores an old evaluation after the subject changes, including its loading completion', async () => {
    let finish!: (value: Evaluation) => void; const spy = vi.spyOn(api, 'evaluate').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(evaluationSchema.parse(fixtures.evaluations.excluded)); panel(); input('Fictional subject ID', 'SYN-02307'); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); const oldSignal = spy.mock.calls[0][2];
    input('Fictional subject ID', 'SYN-07275'); expect(oldSignal?.aborted).toBe(true); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); await screen.findByText('False · feature disabled'); await act(async () => finish(evaluationSchema.parse(fixtures.evaluations.included))); expect(screen.queryByText('True · feature enabled')).not.toBeInTheDocument(); expect(screen.getByRole('region', { name: 'Evaluation result' })).toHaveTextContent('SYN-07275');
  });
  it('invalidates pending responses when its scope changes and when unmounted', async () => {
    let finish!: (value: Evaluation) => void; const spy = vi.spyOn(api, 'evaluate').mockImplementation(() => new Promise(resolve => { finish = resolve; })); const view = panel(); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' }));
    view.rerender(<EvaluationPanel scope={{ projectId: 'p1', environment: 'staging' }} selectedKey="new_checkout" savedRevision={1} dirty={false} />); expect(spy.mock.calls[0][2]?.aborted).toBe(true); await act(async () => finish(evaluationSchema.parse(fixtures.evaluations.included))); expect(screen.queryByRole('region', { name: 'Evaluation result' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); view.unmount(); expect(spy.mock.calls[1][2]?.aborted).toBe(true); await act(async () => finish(evaluationSchema.parse(fixtures.evaluations.included)));
  });
  it('recovers from an evaluation network failure without losing inputs', async () => {
    vi.spyOn(api, 'evaluate').mockRejectedValueOnce(new Error('Evaluation unavailable')).mockResolvedValueOnce(evaluationSchema.parse(fixtures.evaluations.included)); panel(); input('Fictional subject ID', 'SYN-02307'); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); expect(await screen.findByRole('alert')).toHaveTextContent('Evaluation unavailable'); expect(screen.getByRole('textbox', { name: 'Fictional subject ID' })).toHaveValue('SYN-02307'); await userEvent.click(screen.getByRole('button', { name: 'Evaluate flag' })); await waitFor(() => expect(screen.getByRole('region', { name: 'Evaluation result' })).toBeInTheDocument());
  });
});
