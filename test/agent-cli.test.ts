import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { afterAll, expect, test } from 'vitest';

const data = mkdtempSync(join(tmpdir(), 'magic-word-cli-'));
const script = fileURLToPath(new URL('../scripts/agent.mjs', import.meta.url));
function run(args: string[], input?: string) {
  return spawnSync(process.execPath, [script, ...args], {
    env: { PATH: process.env.PATH, MAGICWORD_DATA_DIR: data, MAGICWORD_READ_ONLY: '1' },
    input, encoding: 'utf8', timeout: 25_000,
  });
}
afterAll(() => rmSync(data, { recursive: true, force: true }));

test('a shell-only client can discover, inspect and call MCP tools in read-only mode', () => {
  const listed = run(['list']);
  expect(listed.status, listed.stderr).toBe(0);
  const names = JSON.parse(listed.stdout);
  expect(names).toContain('channel_connections');
  expect(names).not.toContain('save_channel_rule');
  const described = run(['describe', 'channel_connections']);
  expect(JSON.parse(described.stdout).inputSchema.type).toBe('object');
  const status = run(['call', 'status', '-'], '{}');
  expect(JSON.parse(status.stdout).mode).toBe('demo');
  expect(run(['call', 'save_channel_rule', '{}']).status).not.toBe(0);
}, 35_000);
