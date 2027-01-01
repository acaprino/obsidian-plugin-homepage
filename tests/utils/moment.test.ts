import { expect, it, vi } from 'vitest';
import { moment } from '../../src/utils/moment';

vi.mock('obsidian', async (importOriginal) => {
  const host = await importOriginal<typeof import('obsidian')>();
  return { moment: { default: host.moment } };
});

it('uses the host clock when Moment is exposed as a module namespace', () => {
  expect(moment(1234).valueOf()).toBe(1234);
});
