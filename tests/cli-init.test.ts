import { describe, expect, it } from 'vitest';
import {
  RULE_END_MARKER,
  RULE_START_MARKER,
  upsertMarkedBlock,
} from '../src/cli/index.js';

describe('upsertMarkedBlock (global GEMINI.md rule installer)', () => {
  const blockV1 = `${RULE_START_MARKER}\n# Rule v1\n${RULE_END_MARKER}`;
  const blockV2 = `${RULE_START_MARKER}\n# Rule v2\n${RULE_END_MARKER}`;

  it('creates content when existing file is empty', () => {
    expect(upsertMarkedBlock('', blockV1)).toBe(`${blockV1}\n`);
  });

  it('appends without overwriting existing user rules', () => {
    const existing = '# My Personal Rules\nAlways use strict TypeScript.\n';
    const result = upsertMarkedBlock(existing, blockV1);
    expect(result).toContain('# My Personal Rules');
    expect(result).toContain('Always use strict TypeScript.');
    expect(result).toContain('# Rule v1');
  });

  it('replaces existing marked block idempotently while preserving surrounding content', () => {
    const initial = `# Top\n\n${blockV1}\n\n# Bottom\n`;
    const updated = upsertMarkedBlock(initial, blockV2);
    expect(updated).toContain('# Top');
    expect(updated).toContain('# Bottom');
    expect(updated).toContain('# Rule v2');
    expect(updated).not.toContain('# Rule v1');
    expect(updated.match(new RegExp(RULE_START_MARKER, 'g'))).toHaveLength(1);

    // Running again produces identical output
    expect(upsertMarkedBlock(updated, blockV2)).toBe(updated);
  });
});
