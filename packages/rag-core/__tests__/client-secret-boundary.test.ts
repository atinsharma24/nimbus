import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const appRoot = new URL('../../../apps/web/app/', import.meta.url);

function sourceFiles(directory: URL): URL[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    return entry.isDirectory() ? sourceFiles(file) : /\.[cm]?[jt]sx?$/.test(entry.name) ? [file] : [];
  });
}

// Conservative direct-source guard, not a parser or a transitive bundle audit.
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

describe('client secret boundary', () => {
  it('keeps use-client sources free of server packages and private environment access', () => {
    const clients = sourceFiles(appRoot).map(file => ({ file, source: readFileSync(file, 'utf8') }))
      .filter(({ source }) => /^\s*['"]use client['"]\s*;?\s*$/m.test(source));
    expect(clients.length).toBeGreaterThan(0);
    const failures = clients.flatMap(({ file, source }) => violations(source)
      .map(issue => `${file.pathname.slice(appRoot.pathname.length)}: ${issue}`));
    expect(failures).toEqual([]);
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
