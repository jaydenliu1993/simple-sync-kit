import { describe, expect, it } from 'vitest';
import { SYNC_TARGET_PRESETS } from '@simple-sync-kit/core';
import { SIMPLE_SYNC_THEME_CSS, formatCooldown, groupPresets, injectSimpleSyncStyles } from '../src';

describe('react-ui', () => {
  it('defines all semantic CSS variables', () => {
    for (const v of ['accent', 'accent-hover', 'accent-fg', 'bg', 'surface', 'surface-muted', 'border', 'text', 'text-muted', 'success', 'warning', 'danger', 'radius']) {
      expect(SIMPLE_SYNC_THEME_CSS).toContain(`--ssk-${v}:`);
    }
  });

  it('injectSimpleSyncStyles is a no-op without a DOM', () => {
    expect(injectSimpleSyncStyles()).toBeNull();
  });

  it('formats cooldown as MM:SS', () => {
    expect(formatCooldown(0)).toBe('00:00');
    expect(formatCooldown(65)).toBe('01:05');
    expect(formatCooldown(600)).toBe('10:00');
  });

  it('groups presets without losing any', () => {
    const groups = groupPresets(SYNC_TARGET_PRESETS);
    expect(groups.length).toBeGreaterThanOrEqual(4);
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(SYNC_TARGET_PRESETS.length);
  });
});
