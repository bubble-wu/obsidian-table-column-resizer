import esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = mkdtempSync(path.join(tmpdir(), 'table-column-resizer-tests-'));
const outfile = path.join(outdir, 'table-resize.test.cjs');

try {
	await esbuild.build({
		entryPoints: [path.join(root, 'tests/table-resize.test.ts')],
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outfile,
		external: ['node:test', 'node:assert', 'node:assert/strict'],
	});
	const result = spawnSync(process.execPath, ['--test', outfile], { stdio: 'inherit' });
	process.exit(result.status ?? 1);
} finally {
	rmSync(outdir, { recursive: true, force: true });
}
