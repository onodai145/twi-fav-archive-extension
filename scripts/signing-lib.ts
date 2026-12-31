/** Everything `npm run build` needs, and nothing else: no tests, docs or captures leave this machine. */
const SOURCE_PATHS = [
  'extension',
  ':(exclude)extension/tests',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'wxt.config.ts',
  'BUILD.md',
];

const CREDENTIALS = ['WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET'] as const;

/** `git archive` only reads committed objects, so untracked and ignored files cannot slip in. */
export function sourceArchiveArgs(output: string, rev = 'HEAD'): string[] {
  return ['archive', '--format=zip', '-o', output, rev, '--', ...SOURCE_PATHS];
}

/** The credentials are absent on purpose: web-ext reads them from the environment, unseen in the process list. */
export function webExtSignArgs(o: { sourceDir: string; artifactsDir: string; sourceZip: string }): string[] {
  return [
    'sign',
    '--channel', 'unlisted',
    '--source-dir', o.sourceDir,
    '--artifacts-dir', o.artifactsDir,
    '--upload-source-code', o.sourceZip,
    '--no-config-discovery',
    '--no-input',
  ];
}

/** Problems that must stop a signing run before anything is uploaded. */
export function preflight(env: Record<string, string | undefined>, gitStatus: string): string[] {
  const problems: string[] = CREDENTIALS.filter((name) => !env[name]).map((name) => `環境変数 ${name} が設定されていません`);
  if (gitStatus.trim() !== '') {
    problems.push('未コミットの変更があります。アップロードするソースとビルドを一致させるため、先にコミットしてください');
  }
  return problems;
}
