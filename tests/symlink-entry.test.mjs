import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));

for (const [script, args, code] of [
  ['privacy-scan.mjs', ['data'], 1],
  ['init-library.mjs', [], 2],
  ['preview.mjs', ['missing-dir'], null]
]) {
  test(`经软链接路径调用 ${script} 仍执行主流程`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cfi-link-'));
    try {
      await symlink(REPO, path.join(root, 'skill'));
      await mkdir(path.join(root, 'data'));
      await writeFile(path.join(root, 'data', 'a.md'), ['电话 138', '0013', '8000\n'].join(''));
      const r = spawnSync(process.execPath, [path.join(root, 'skill', 'scripts', script), ...args], { cwd: root, encoding: 'utf8', timeout: 5000 });
      if (code === null) assert.notEqual(r.status, 0);
      else assert.equal(r.status, code, r.stderr);
      assert.notEqual(r.stdout + r.stderr, '');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
