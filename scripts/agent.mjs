// Any shell-capable client can use the same tool catalog and permissions as local MCP.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const usage = 'Usage: npm run --silent agent -- list | describe TOOL | call TOOL [JSON or - for stdin]';
async function main([action, name, input, ...extra]) {
  if (!action || ['help', '--help', '-h'].includes(action)) {
    console.log(usage);
    return;
  }
  if (extra.length || !['list', 'describe', 'call'].includes(action) ||
      (action === 'list' ? name !== undefined : !name) || (action !== 'call' && input !== undefined))
    throw Error(usage);
  let args = {};
  if (input !== undefined) {
    args = JSON.parse(input === '-' ? readFileSync(0, 'utf8') : input);
    if (args === null || typeof args !== 'object' || Array.isArray(args))
      throw Error('Tool arguments must be a JSON object.');
  }
  const client = new Client({ name: 'magic-word-cli', version: '1' });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('MAGICWORD_') || key.startsWith('COMPOSIO_')));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../mcp/stdio.mjs', import.meta.url))],
    env,
    stderr: 'inherit',
  });
  try {
    await client.connect(transport);
    if (action === 'call') {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 360_000 });
      if (result.isError) throw Error(result.content?.find(item => item.type === 'text')?.text || 'Tool call failed.');
      const first = result.content?.[0];
      if (result.content?.length === 1 && first.type === 'text')
        console.log(first.text);
      else console.log(JSON.stringify(result, null, 2));
      return;
    }
    let cursor;
    const catalog = [];
    do {
      const page = await client.listTools(cursor ? { cursor } : {});
      catalog.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    if (action === 'list') console.log(JSON.stringify(catalog.map(tool => tool.name), null, 2));
    else {
      const tool = catalog.find(item => item.name === name);
      if (!tool) throw Error('Tool unavailable on this connection: ' + name);
      console.log(JSON.stringify(tool, null, 2));
    }
  } finally {
    await client.close();
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
