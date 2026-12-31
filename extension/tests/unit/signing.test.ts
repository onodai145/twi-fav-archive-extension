import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { preflight, sourceArchiveArgs, webExtSignArgs } from '../../../scripts/signing-lib';

describe('source archive uploaded for review', () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'signing-'));
    git('init', '-q');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('holds what the build needs and nothing else, even if other files are tracked', () => {
    const wanted = [
      'BUILD.md', 'package-lock.json', 'package.json', 'tsconfig.json', 'wxt.config.ts',
      'extension/entrypoints/background.ts', 'extension/src/intake/intake.ts',
    ];
    const unwanted = [
      'docs/poc-findings.md', 'raw-captures/like.json', 'extension/tests/fixtures/tweet.json',
      'scripts/sign.ts', '.gitignore', 'vitest.config.ts', '.env',
    ];
    for (const f of [...wanted, ...unwanted]) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), 'x');
    }
    git('add', '-A', '-f');
    const out = join(dir, 'source.zip');

    git(...sourceArchiveArgs(out, git('write-tree')));

    const entries = execFileSync('unzip', ['-Z1', out], { encoding: 'utf8' }).split('\n').filter((e) => e && !e.endsWith('/'));
    expect(entries.sort()).toEqual(wanted.sort());
  });
});

describe('web-ext sign arguments', () => {
  const args = webExtSignArgs({ sourceDir: 'build', artifactsDir: 'dist', sourceZip: 'dist/src.zip' });
  const valueOf = (flag: string) => args[args.indexOf(flag) + 1];

  it('signs for self-distribution, with the source attached', () => {
    expect(args[0]).toBe('sign');
    expect(valueOf('--channel')).toBe('unlisted');
    expect(valueOf('--source-dir')).toBe('build');
    expect(valueOf('--artifacts-dir')).toBe('dist');
    expect(valueOf('--upload-source-code')).toBe('dist/src.zip');
  });

  it('leaves the credentials to the environment and ignores stray config files', () => {
    expect(args.join(' ')).not.toMatch(/--api-(key|secret)/);
    expect(args).toContain('--no-config-discovery');
  });
});

describe('preflight', () => {
  const env = { WEB_EXT_API_KEY: 'user:1:2', WEB_EXT_API_SECRET: 's3cret-value' };

  it('passes with both credentials and a clean tree', () => {
    expect(preflight(env, '')).toEqual([]);
  });

  it('names each missing credential', () => {
    const problems = preflight({ WEB_EXT_API_KEY: '' }, '').join('\n');
    expect(problems).toContain('WEB_EXT_API_KEY');
    expect(problems).toContain('WEB_EXT_API_SECRET');
  });

  it('refuses a dirty tree, so the uploaded source matches the build', () => {
    expect(preflight(env, ' M extension/src/x.ts\n')).toHaveLength(1);
  });

  it('never prints a credential value', () => {
    expect(preflight({ WEB_EXT_API_SECRET: 's3cret-value' }, '?? x').join('\n')).not.toContain('s3cret-value');
  });
});
