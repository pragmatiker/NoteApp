import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

/** Builds the real server once, so the tests cover both ends of the protocol. */
export default function setup(project: TestProject) {
  const dir = mkdtempSync(join(tmpdir(), 'noteapp-'));
  const binary = join(dir, 'noteapp');
  execFileSync('go', ['build', '-o', binary, '.'], { cwd: join(import.meta.dirname, '../../server'), stdio: 'inherit' });
  project.provide('binary', binary);
  return () => rmSync(dir, { recursive: true });
}

declare module 'vitest' {
  interface ProvidedContext {
    binary: string;
  }
}
