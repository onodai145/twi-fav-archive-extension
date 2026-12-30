import { readFileSync } from 'node:fs';
import { checkManifest } from './manifest-check';

const path = process.argv[2] ?? '.output/firefox-mv3/manifest.json';
const problems = checkManifest(JSON.parse(readFileSync(path, 'utf8')));
if (problems.length > 0) {
  console.error(problems.map((p) => `- ${p}`).join('\n'));
  process.exit(1);
}
console.log('manifest OK');
