import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { preflight, sourceArchiveArgs, webExtSignArgs } from './signing-lib';

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: 'inherit' });

const problems = preflight(process.env, execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }));
if (problems.length > 0) {
  console.error(problems.map((p) => `- ${p}`).join('\n'));
  process.exit(1);
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const sourceDir = '.output/firefox-mv3';
const artifactsDir = 'dist';
const sourceZip = `${artifactsDir}/x-like-archive-${version}-source.zip`;

run('npm', ['run', 'build']);
run('npm', ['run', 'verify:manifest']);
mkdirSync(artifactsDir, { recursive: true });
run('git', sourceArchiveArgs(sourceZip));
run('npx', ['--no-install', 'web-ext', ...webExtSignArgs({ sourceDir, artifactsDir, sourceZip })]);
