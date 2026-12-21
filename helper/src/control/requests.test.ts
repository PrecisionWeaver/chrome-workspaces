import { describe, expect, it } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { type Guarded, requestGuard } from './requests';

describe('requestGuard', () => {
  it('lets through the messages it names, typed as those, and no other', () => {
    const isListOrRefresh = requestGuard('listRepos', 'refreshReviews');
    const named: Guarded<typeof isListOrRefresh>['type'][] = ['listRepos', 'refreshReviews'];
    for (const type of named) expect(isListOrRefresh({ type })).toBe(true);
    expect(isListOrRefresh({ type: 'listPrompts' } as ControlToHelper)).toBe(false);
  });
});
