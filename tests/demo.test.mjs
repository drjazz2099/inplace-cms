import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const demoPath = path.resolve(__dirname, '../demo/server.mjs');

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

test('demo server boots cleanly, serves HTML, seeds CMS keys, and responds on critique and hotspots endpoints', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inplace-cms-demo-'));
  const contentFile = path.join(dir, 'content.json');
  const port = await getFreePort();

  const child = spawn(process.execPath, [demoPath], {
    env: { ...process.env, PORT: String(port), CONTENT_FILE: contentFile },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Demo server did not start in time')), 5000);
      child.stdout.on('data', (chunk) => {
        if (chunk.toString('utf8').includes('listening')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Demo server exited early with code ${code}`));
      });
    });

    const base = `http://127.0.0.1:${port}`;
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('inplace-cms'));

    const critiqueRes = await fetch(`${base}/api/cms/content/hero.headline/critique`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(critiqueRes.status, 200);
    const critique = await critiqueRes.json();
    assert.equal(critique.grade, 'A');

    const hotspotsRes = await fetch(`${base}/api/cms/analytics/hotspots?days=14`);
    assert.equal(hotspotsRes.status, 200);
    const hotspots = await hotspotsRes.json();
    assert.equal(hotspots.hotspots[0].quadrant, 'fix-first');
    assert.equal(hotspots.hotspots[0].path, '/');

    const miss = await fetch(`${base}/does-not-exist`);
    assert.equal(miss.status, 404);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
