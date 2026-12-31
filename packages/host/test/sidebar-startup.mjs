import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = await mkdtemp(join(tmpdir(), 'tvemu-startup-'));
try {
    const stub = join(home, 'unresponsive-shell');
    await writeFile(stub, '#!/bin/sh\nexec sleep 60\n', { mode: 0o700 });
    const result = spawnSync(
        process.execPath,
        [join(import.meta.dirname, '../dist/cli.js'), 'start', '--profile', 'tizen-10.0', '--no-sdb'],
        { env: { ...process.env, TVEMU_HOME: home, TVEMU_CHROMIUM_130: stub }, timeout: 25000, encoding: 'utf8' },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /window did not connect in 15 seconds/);
    assert.ok(!existsSync(join(home, 'run.json')));
    console.log('PASS shutdown after window startup timeout');
} finally {
    await rm(home, { recursive: true, force: true });
}
