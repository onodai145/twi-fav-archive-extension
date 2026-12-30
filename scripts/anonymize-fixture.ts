/// <reference types="node" />
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { anonymizeResponse, findLeaks } from './anonymize-lib';

const FIXTURE_DIR = resolve('extension', 'tests', 'fixtures');

function main(): number {
  const [input, name] = process.argv.slice(2);
  if (!input || !name) {
    console.error('usage: npm run anonymize -- <raw-captures/response.json> <fixture-name>');
    return 2;
  }
  const out = resolve(FIXTURE_DIR, `${basename(name, '.json')}.json`);
  if (!out.startsWith(FIXTURE_DIR + sep)) {
    console.error('refusing to write outside the fixtures directory');
    return 2;
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(resolve(input), 'utf8'));
  } catch {
    // The default parse error quotes the input, which may be real captured content.
    console.error('could not read the input as JSON. Nothing was written.');
    return 1;
  }
  const { output, originals, syntheticIds } = anonymizeResponse(json);
  const text = JSON.stringify(output, null, 2);
  const leaks = findLeaks(JSON.parse(text), originals, syntheticIds);
  if (leaks.length > 0) {
    console.error(`leak check failed: ${leaks.join(', ')}. Nothing was written.`);
    return 1;
  }
  if (output.data.fixture_nodes.length === 0) {
    console.error('no tweet nodes found in the input. Nothing was written.');
    return 1;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text + '\n');
  console.log(`wrote ${out} (${output.data.fixture_nodes.length} nodes)`); // counts only, no content
  return 0;
}

process.exit(main());
