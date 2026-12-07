import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

// Node 20 cannot import TypeScript directly. Compile the tested, dependency-free
// helpers with the workspace compiler, then use the same node:test runner on CI
// and locally. No runtime loader, native type stripping, or new dependency.
const components = new URL('../apps/web/app/components/', import.meta.url);
const testsDir = new URL('__tests__/', components);
const scratch = await mkdtemp(join(tmpdir(), 'nimbus-frontend-'));
try {
  for (const name of ['chat-stream', 'frontend-request']) {
    const source = await readFile(new URL(`${name}.ts`, components), 'utf8');
    const result = ts.transpileModule(source, {
      fileName: `${name}.ts`,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    });
    await writeFile(join(scratch, `${name}.mjs`), result.outputText);
  }
  const tests = (await readdir(testsDir)).filter((name) => name.endsWith('.test.mjs')).sort();
  if (!tests.length) throw new Error('No frontend tests found');
  for (const name of tests) {
    const source = await readFile(new URL(name, testsDir), 'utf8');
    await writeFile(join(scratch, name), source.replace(/(['"])\.\.\/(chat-stream|frontend-request)\.ts\1/g, '$1./$2.mjs$1'));
  }
  const result = spawnSync(process.execPath, ['--test', ...tests.map((name) => join(scratch, name))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
