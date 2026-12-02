export const dateLabel = (value: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
export function rolloutNumber(value: string) { if (!/^(0|[1-9]\d{0,2})(?![\s\S])/.test(value) || Number(value) > 100) throw new Error('Enter a whole rollout percentage from 0 to 100.'); return Number(value); }
export const environmentNames = { development: 'Development', staging: 'Staging' };
export const reasonNames = { missing: 'Missing flag', disabled: 'Disabled', zero_rollout: 'Zero rollout', full_rollout: 'Full rollout', included: 'Included', excluded: 'Excluded' };
