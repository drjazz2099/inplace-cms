#!/usr/bin/env node
import path from 'node:path';
import { createCmsStore, createJsonFileAdapter } from '../../core/src/index.mjs';
import { createCmsMcpServer } from './index.mjs';

function parseArgs(argv) {
  const args = { file: './content.json', author: 'mcp-agent' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) {
      args.file = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--author' && argv[i + 1]) {
      args.author = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const { file, author } = parseArgs(process.argv.slice(2));
const adapter = createJsonFileAdapter(path.resolve(file));
const store = createCmsStore({ adapter });
const server = createCmsMcpServer({ store, author });
server.startStdio();
