import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildPromptWithFiles,
  loadAttachedFiles,
  parseMultiFileOutput,
  writeMultiFileOutputs,
  writeOutputToFile,
} from '../src/orchestrator/file-passthrough.js';

describe('file-passthrough', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-files-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('loads text files and builds prompt with fenced file blocks', async () => {
    const fileA = path.join(tmpDir, 'hello.ts');
    await fs.writeFile(fileA, 'export const x = 1;\n', 'utf-8');

    const loaded = await loadAttachedFiles([fileA]);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.bytes).toBe(Buffer.byteLength('export const x = 1;\n'));

    const prompt = buildPromptWithFiles('Review this file', loaded);
    expect(prompt).toContain('Review this file');
    expect(prompt).toContain(`<file path="${fileA}">`);
    expect(prompt).toContain('```ts');
    expect(prompt).toContain('export const x = 1;');
  });

  it('returns original prompt unchanged when no files are attached', () => {
    expect(buildPromptWithFiles('Just a prompt', [])).toBe('Just a prompt');
  });

  it('rejects missing files, directories, binary files, and oversized payloads', async () => {
    await expect(loadAttachedFiles([path.join(tmpDir, 'nope.txt')])).rejects.toThrow(/not found/i);
    await expect(loadAttachedFiles([tmpDir])).rejects.toThrow(/not a regular file/i);

    const binFile = path.join(tmpDir, 'data.bin');
    await fs.writeFile(binFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    await expect(loadAttachedFiles([binFile])).rejects.toThrow(/binary/i);

    const bigFile = path.join(tmpDir, 'big.txt');
    await fs.writeFile(bigFile, 'a'.repeat(500), 'utf-8');
    await expect(loadAttachedFiles([bigFile], 100)).rejects.toThrow(/exceeds limit/i);
  });

  it('writes output to nested paths and produces compact summary for long output', async () => {
    const outPath = path.join(tmpDir, 'out', 'nested', 'result.md');
    const longContent = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: ${'x'.repeat(25)}`).join('\n');

    const res = await writeOutputToFile(outPath, longContent);
    expect(res.resolvedPath).toBe(path.resolve(outPath));
    expect(res.lines).toBe(40);
    expect(res.bytes).toBe(Buffer.byteLength(longContent, 'utf-8'));
    expect(res.summary).toContain('[truncated;');

    const onDisk = await fs.readFile(outPath, 'utf-8');
    expect(onDisk).toBe(longContent);
  });

  it('handles empty output cleanly', async () => {
    const outPath = path.join(tmpDir, 'empty.txt');
    const res = await writeOutputToFile(outPath, '');
    expect(res.bytes).toBe(0);
    expect(res.lines).toBe(0);
    expect(res.summary).toBe('');
  });

  it('uses a longer code fence when attached files contain triple backticks', async () => {
    const mdFile = path.join(tmpDir, 'doc.md');
    await fs.writeFile(mdFile, '# Example\n```ts\nconst a = 1;\n```\n', 'utf-8');
    const loaded = await loadAttachedFiles([mdFile]);
    const prompt = buildPromptWithFiles('Review docs', loaded);
    expect(prompt).toContain('````md');
    expect(prompt).toContain('\n````\n</file>');
  });

  it('parses and writes multiple files safely under output_dir', async () => {
    const response = [
      'Here are the generated files:',
      '<!-- file: mock-1.html -->',
      '```html',
      '<h1>Mock 1</h1>',
      '```',
      '',
      '### File: `nested/mock-2.css`',
      '```css',
      'body { margin: 0; }',
      '```',
    ].join('\n');

    const parsed = parseMultiFileOutput(response);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.relativePath).toBe('mock-1.html');
    expect(parsed[1]?.relativePath).toBe('nested/mock-2.css');

    const outDir = path.join(tmpDir, 'multi-out');
    const written = await writeMultiFileOutputs(outDir, response);
    expect(written.files).toHaveLength(2);
    expect(await fs.readFile(path.join(outDir, 'mock-1.html'), 'utf-8')).toBe('<h1>Mock 1</h1>');
    expect(await fs.readFile(path.join(outDir, 'nested', 'mock-2.css'), 'utf-8')).toBe(
      'body { margin: 0; }',
    );
  });

  it('rejects path traversal and absolute paths in writeMultiFileOutputs', async () => {
    const outDir = path.join(tmpDir, 'safe-out');
    const traversal = '<!-- file: ../escape.txt -->\n```txt\nevil\n```';
    await expect(writeMultiFileOutputs(outDir, traversal)).rejects.toThrow(/outside output_dir/i);

    const absPath = path.join(tmpDir, 'abs.txt');
    const absolute = `<!-- file: ${absPath} -->\n\`\`\`txt\nevil\n\`\`\``;
    await expect(writeMultiFileOutputs(outDir, absolute)).rejects.toThrow(/absolute path/i);
  });

  it('falls back to response.md when no multi-file blocks are detected', async () => {
    const outDir = path.join(tmpDir, 'fallback-out');
    const written = await writeMultiFileOutputs(outDir, 'Plain markdown answer.');
    expect(written.files).toHaveLength(1);
    expect(written.files[0]?.path).toBe(path.join(path.resolve(outDir), 'response.md'));
    expect(await fs.readFile(path.join(outDir, 'response.md'), 'utf-8')).toBe(
      'Plain markdown answer.',
    );
  });
});
