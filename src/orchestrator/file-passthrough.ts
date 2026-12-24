import fs from 'node:fs/promises';
import path from 'node:path';

export interface LoadedFile {
  requestedPath: string;
  resolvedPath: string;
  bytes: number;
  content: string;
}

export interface WrittenOutputSummary {
  resolvedPath: string;
  bytes: number;
  lines: number;
  summary: string;
}

const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024; // 2 MB
const SUMMARY_PREVIEW_CHARS = 500;

function looksBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Reads files from disk on the MCP server side so the orchestrator (Antigravity)
 * does not need to spend its own context tokens reading them.
 */
export async function loadAttachedFiles(
  filePaths: string[],
  maxTotalBytes: number = DEFAULT_MAX_TOTAL_BYTES,
): Promise<LoadedFile[]> {
  const loaded: LoadedFile[] = [];
  let totalBytes = 0;

  for (const requestedPath of filePaths) {
    const resolvedPath = path.resolve(requestedPath);
    let stat;
    try {
      stat = await fs.stat(resolvedPath);
    } catch {
      throw new Error(`Attached file not found: ${requestedPath} (resolved: ${resolvedPath})`);
    }

    if (!stat.isFile()) {
      throw new Error(`Attached path is not a regular file: ${requestedPath}`);
    }

    totalBytes += stat.size;
    if (totalBytes > maxTotalBytes) {
      throw new Error(
        `Total attached file size (${totalBytes} bytes) exceeds limit of ${maxTotalBytes} bytes.`,
      );
    }

    const buffer = await fs.readFile(resolvedPath);
    if (looksBinary(buffer)) {
      throw new Error(
        `Attached file appears to be binary and cannot be inlined as text: ${requestedPath}`,
      );
    }

    loaded.push({
      requestedPath,
      resolvedPath,
      bytes: buffer.byteLength,
      content: buffer.toString('utf-8'),
    });
  }

  return loaded;
}

function computeSafeFence(content: string): string {
  const matches = content.match(/`{3,}/g);
  if (!matches) return '```';
  let maxLen = 3;
  for (const m of matches) {
    if (m.length > maxLen) maxLen = m.length;
  }
  return '`'.repeat(maxLen + 1);
}

export function buildPromptWithFiles(prompt: string, files: LoadedFile[]): string {
  if (files.length === 0) {
    return prompt;
  }

  const sections = files.map((f) => {
    const ext = path.extname(f.resolvedPath).replace(/^\./, '');
    const fence = computeSafeFence(f.content);
    const safePath = f.requestedPath.replace(/"/g, '&quot;');
    return [
      `<file path="${safePath}">`,
      `${fence}${ext}`,
      f.content,
      fence,
      '</file>',
    ].join('\n');
  });

  return `${prompt}\n\n---\nAttached files (${files.length}):\n\n${sections.join('\n\n')}`;
}

export async function writeOutputToFile(
  outputFile: string,
  content: string,
): Promise<WrittenOutputSummary> {
  const resolvedPath = path.resolve(outputFile);
  await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
  await fs.writeFile(resolvedPath, content, 'utf-8');

  const bytes = Buffer.byteLength(content, 'utf-8');
  const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  const trimmed = content.trim();
  const summary =
    trimmed.length <= SUMMARY_PREVIEW_CHARS
      ? trimmed
      : `${trimmed.slice(0, SUMMARY_PREVIEW_CHARS)}... [truncated; full ${bytes} bytes / ${lines} lines written to ${resolvedPath}]`;

  return {
    resolvedPath,
    bytes,
    lines,
    summary,
  };
}
