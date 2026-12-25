import { describe, expect, it } from 'vitest';
import { SIMPLE_SYNC_KIT_VERSION, SIMPLE_SYNC_LAYOUT_VERSION } from '@simple-sync-kit/core';
import { WORKER_PROXY_VERSION } from '@simple-sync-kit/worker';

describe('simple-sync-kit workspace smoke', () => {
  it('exports SemVer version and layout v2 constants', () => {
    expect(SIMPLE_SYNC_KIT_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(SIMPLE_SYNC_LAYOUT_VERSION).toBe(2);
    expect(WORKER_PROXY_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
