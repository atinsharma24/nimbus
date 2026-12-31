import { readdirSync, readFileSync } from 'node:fs';
import { extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const webRoot = fileURLToPath(new URL('../../../apps/web/', import.meta.url));
const sourceExtension = /\.[cm]?[jt]sx?$/;
const serverPackage = /^@nimbus\/(?:config|db|rag-core)(?:\/|$)/;
const webPackage = JSON.parse(readFileSync(resolve(webRoot, 'package.json'), 'utf8'));
const externalPackages = new Set<string>(Object.keys(webPackage.dependencies));

function sourceFiles(directory: URL): URL[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (['node_modules', '.next', '.git', 'dist', 'coverage'].includes(entry.name)) return [];
    const file = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    return entry.isDirectory() ? sourceFiles(file) : entry.isFile() && sourceExtension.test(entry.name) ? [file] : [];
  });
}

// Keep the existing conservative source checks on every reached module.
// Reject server-package string literals (including subpaths/dynamic imports).
// Computed env access and env aliases are rejected rather than guessed public.
function violations(source: string): string[] {
  const issues: string[] = [];
  if (/['"]@nimbus\/(?:config|db|rag-core)(?:\/[^'"\s]*)?['"]/.test(source)) {
    issues.push('server package reference');
  }
  for (const match of source.matchAll(/\bprocess\s*(?:\.\s*env|\[\s*['"]env['"]\s*\])/g)) {
    const suffix = source.slice(match.index! + match[0].length);
    if (!/^\s*(?:\.\s*NEXT_PUBLIC_[A-Za-z0-9_$]+\b|\[\s*(['"])NEXT_PUBLIC_[A-Za-z0-9_$]+\1\s*\])/.test(suffix)) {
      issues.push('non-public or computed environment reference');
    }
  }
  return issues;
}

function isClient(file: ts.SourceFile): boolean {
  // Only string-expression statements in the leading directive prologue count.
  // The parser handles comments, ASI and same-line declarations for us.
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return false;
    if (statement.expression.text === 'use client') return true;
  }
  return false;
}

function imports(file: ts.SourceFile): { specifiers: string[]; issues: string[] } {
  const specifiers: string[] = [];
  const issues: string[] = [];
  const unsupported = () => { issues.push('non-literal or unsupported module import'); };
  function add(node: ts.Node | undefined): void {
    if (node && ts.isStringLiteral(node) && node.text) specifiers.push(node.text);
    else unsupported();
  }
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression);
      else unsupported();
    } else if (ts.isImportTypeNode(node)) {
      add(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      if (node.arguments.length === 1 && !node.questionDotToken) add(node.arguments[0]);
      else unsupported();
    } else if (ts.isIdentifier(node) && node.text === 'require') {
      // Refuse aliases, require.resolve, member loaders, optional calls, etc.
      if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) unsupported();
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)
      && node.argumentExpression.text === 'require') {
      unsupported();
    } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      unsupported(); // import.meta loaders need a bundler-specific analysis.
    }
    ts.forEachChild(node, visit);
  }
  if (file.referencedFiles.length || file.typeReferenceDirectives.length || file.libReferenceDirectives.length) {
    unsupported();
  }
  visit(file);
  return { specifiers, issues };
}

function graphViolations(sources: ReadonlyMap<string, string>, root: string, options: ts.CompilerOptions): string[] {
  // Both parsing and resolution see only this source map. They cannot read
  // credentials, load modules, or traverse installed third-party packages.
  const host: ts.CompilerHost = {
    getSourceFile: (file, languageVersion) => {
      const source = sources.get(file);
      return source === undefined ? undefined : ts.createSourceFile(file, source, languageVersion, true);
    },
    getDefaultLibFileName: () => '',
    writeFile: () => {},
    getCurrentDirectory: () => root,
    getDirectories: () => [],
    fileExists: file => sources.has(file),
    readFile: file => sources.get(file),
    getCanonicalFileName: file => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };
  const program = ts.createProgram([...sources.keys()], {
    ...options, noResolve: true, noLib: true, allowJs: true, jsx: ts.JsxEmit.Preserve,
  }, host);
  const visited = new Set<string>();
  const failures: string[] = [];
  function visit(file: ts.SourceFile): void {
    if (visited.has(file.fileName)) return;
    visited.add(file.fileName);
    const name = relative(root, file.fileName).split(sep).join('/');
    const report = (issue: string) => { failures.push(`${name}: ${issue}`); };
    if (name.startsWith('lib/server/') || name.startsWith('app/api/')) {
      report('server-only module');
      return;
    }
    if (program.getSyntacticDiagnostics(file).length) {
      report('unparseable source');
      return;
    }
    const dependencies = imports(file);
    [...violations(file.text), ...dependencies.issues].forEach(report);
    for (const specifier of dependencies.specifiers) {
      if (serverPackage.test(specifier)) {
        report('server package reference');
        continue;
      }
      // Bare declared npm dependencies remain outside this local source guard.
      // Everything else (including unknown aliases/assets) must resolve locally.
      const packageName = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!;
      if (externalPackages.has(packageName)) continue;
      // TS does not probe extensionless .mjs/.cjs/.mts/.cts files or their
      // directory indexes. Probe those explicitly through the same resolver.
      const candidates = [specifier];
      if (!extname(specifier)) {
        for (const extension of ['.mjs', '.cjs', '.mts', '.cts']) {
          candidates.push(specifier + extension, `${specifier}/index${extension}`);
        }
      }
      const target = candidates.map(candidate => ts.resolveModuleName(candidate, file.fileName, options, host).resolvedModule)
        .find(result => result !== undefined);
      const dependency = target && program.getSourceFile(target.resolvedFileName);
      if (dependency) visit(dependency);
      else report(`unresolved or unsupported import ${specifier}`);
    }
  }
  program.getSourceFiles().filter(isClient).forEach(visit);
  return failures;
}

function fixture(files: Record<string, string>): string[] {
  const root = resolve('/synthetic-web');
  return graphViolations(new Map(Object.entries(files).map(([file, source]) => [resolve(root, file), source])), root, {
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: root, paths: { '@/*': ['./*'] },
  });
}

describe('client secret boundary', () => {
  it('keeps the local client import graph free of server modules and private environment access', () => {
    const files = sourceFiles(new URL('../../../apps/web/', import.meta.url));
    const sources = new Map(files.map(file => [fileURLToPath(file), readFileSync(file, 'utf8')]));
    const config = ts.readConfigFile(resolve(webRoot, 'tsconfig.json'), file => readFileSync(file, 'utf8'));
    expect(config.error).toBeUndefined();
    const { options, errors } = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, webRoot);
    expect(errors).toEqual([]);
    expect([...sources].some(([file, source]) => isClient(ts.createSourceFile(file, source, ts.ScriptTarget.Latest)))).toBe(true);
    expect(graphViolations(sources, webRoot, options)).toEqual([]);
  });

  it.each([
    "'use client'; import{value}from './helper';",
    '// leading comment\n/* another */\n"use client";',
    "\uFEFF /* leading */ 'use client'/* trailing */;",
    "'use strict'; 'use client';",
    "'use client'\nexport const value = 1;",
  ])('detects a leading client directive: %s', source => {
    expect(isClient(ts.createSourceFile('client.ts', source, ts.ScriptTarget.Latest))).toBe(true);
  });

  it.each([
    '// use client\nexport const value = 1;',
    '/* use client */ export const value = 1;',
    'const example = "use client";',
    'export {};\n"use client";',
    "'use client' + suffix;",
    "('use client');",
    "function example() { 'use client'; }",
  ])('ignores non-directive mentions: %s', source => {
    expect(isClient(ts.createSourceFile('client.ts', source, ts.ScriptTarget.Latest))).toBe(false);
  });

  it('rejects a forbidden import after a same-line directive', () => {
    expect(fixture({ 'app/client.tsx': "'use client'; import{env}from '@nimbus/config';" }))
      .toContain('app/client.tsx: server package reference');
  });

  it.each([
    "import { value } from './helper';",
    "import{value}from'./helper';",
    "import*as helper from'./helper';",
    "import'./helper';",
    "import/* comment */{value}/* comment */from/* comment */'./helper';",
    "import// comment\n'./helper';",
    "export{value}from'./helper';",
    "export*from'./helper';",
    "export*as helper from'./helper';",
    "export/* comment */{value}/* comment */from/* comment */'./helper';",
    "const helper = import(/* comment */'./helper');",
    "const helper = require(/* comment */'./helper');",
    "import helper = require('./helper');",
    "import type{Value}from'./helper';",
    "type Value = import('./helper').Value;",
  ])('follows parsed dependencies transitively: %s', declaration => {
    expect(fixture({
      'app/client.tsx': `'use client'; ${declaration}`,
      'app/helper.ts': "export{value}from'@/lib/nested';",
      'lib/nested/index.mjs': 'export const value = process.env.OPENAI_API_KEY;',
    })).toContain('lib/nested/index.mjs: non-public or computed environment reference');
  });

  it.each(['@/lib/server/access', './api/private'])('rejects server paths through a helper: %s', specifier => {
    expect(fixture({
      'app/client.tsx': "'use client'; import'./helper';",
      'app/helper.ts': `export*from'${specifier}';`,
      'lib/server/access.ts': 'export {};',
      'app/api/private.ts': 'export {};',
    }).some(issue => issue.endsWith('server-only module'))).toBe(true);
  });

  it.each(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'])('resolves %s index modules and cycles', extension => {
    expect(fixture({
      'app/client.tsx': "'use client'; import'./helper';",
      'app/helper/index.ts': `export*from'../cycle${extension}';`,
      [`app/cycle${extension}`]: "import'./client'; export*from'@/lib/shared';",
      'lib/shared/index.tsx': 'export const value = process.env.NEXT_PUBLIC_APP_URL;',
    })).toEqual([]);
  });

  it('uses TypeScript extension substitution and still visits a violation beyond a cycle', () => {
    expect(fixture({
      'app/client.tsx': "'use client'; import'./helper.js';",
      'app/helper.ts': "import'./client'; export*from'@/lib/private';",
      'lib/private.ts': 'export const value = process.env.DATABASE_URL;',
    })).toEqual(['lib/private.ts: non-public or computed environment reference']);
  });

  it.each(['helper.mjs', 'helper.cjs', 'helper.mts', 'helper.cts',
    'helper/index.mjs', 'helper/index.cjs', 'helper/index.mts', 'helper/index.cts'])('resolves extensionless module %s', file => {
    expect(fixture({
      'app/client.tsx': "'use client'; import'@/lib/helper';",
      [`lib/${file}`]: 'export const value = process.env.DATABASE_URL;',
    })).toContain(`lib/${file}: non-public or computed environment reference`);
  });

  it('does not interpret comments, strings or regex literals as dependency declarations', () => {
    expect(fixture({ 'app/client.tsx': `'use client';
      // import'./missing';
      /* export*from'./missing'; require(name); */
      const example = "import('./missing')";
      const pattern = /import('missing')/;
      import{useState as state}from'react';
    ` })).toEqual([]);
  });

  it.each(['./missing', '@/missing', '@unknown/helper', '#private', './asset.css', '../../outside'])('fails closed on unresolved or unsupported targets: %s', specifier => {
    expect(fixture({ 'app/client.tsx': `'use client'; import'${specifier}';` }))
      .toContain(`app/client.tsx: unresolved or unsupported import ${specifier}`);
  });

  it.each([
    'import(name);', 'import("./" + name);', 'import(`./helper`);',
    'import(`./${name}`);', 'require(name);', 'require("./" + name);',
    'import("./helper", options);', 'require("./helper", options);',
    'const load = require; load("./helper");', 'require.resolve("./helper");',
    'module.require("./helper");', 'module["require"]("./helper");',
    'require?.("./helper");', 'import.meta.glob("./*.ts");',
    'import helper = namespace.helper;',
  ])('fails closed on unsupported loaders in a transitive helper: %s', declaration => {
    expect(fixture({
      'app/client.tsx': "'use client'; import'./helper';",
      'app/helper.ts': declaration,
    })).toContain('app/helper.ts: non-literal or unsupported module import');
  });

  it('fails closed on malformed source instead of trusting parser recovery', () => {
    expect(fixture({
      'app/client.tsx': "'use client'; import'./helper';",
      'app/helper.ts': "import{value}from;",
    })).toContain('app/helper.ts: unparseable source');
  });

  it('finds client entries outside app and ignores unreachable server sources', () => {
    expect(fixture({
      'components/client.tsx': "'use client'; import'@/lib/private';",
      'lib/private.ts': 'export const value = process.env.DATABASE_URL;',
      'app/api/unreachable.ts': 'export const value = process.env.GROQ_API_KEY;',
    })).toEqual(['lib/private.ts: non-public or computed environment reference']);
  });

  it.each(['@nimbus/config', '@nimbus/db/src/client', '@nimbus/rag-core'])('rejects transitive server packages: %s', specifier => {
    expect(fixture({
      'app/client.tsx': "'use client'; import'./helper';",
      'app/helper.ts': `export*from'${specifier}';`,
    })).toContain('app/helper.ts: server package reference');
  });

  it.each([
    "import { env } from '@nimbus/config';",
    "export { db } from '@nimbus/db';",
    "const core = import('@nimbus/rag-core');",
    "const db = require('@nimbus/db/src/client');",
    'process.env.OPENAI_API_KEY',
    "process.env['DATABASE_URL']",
    "process['env']['GROQ_API_KEY']",
    'process.env[name]',
    'const { OPENAI_API_KEY } = process.env',
  ])('rejects forbidden direct source: %s', source => {
    expect(violations(source).length).toBeGreaterThan(0);
  });

  it('allows literal public environment names', () => {
    expect(violations("process.env.NEXT_PUBLIC_APP_URL; process.env['NEXT_PUBLIC_APP_URL'];")).toEqual([]);
  });
});
