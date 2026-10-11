/**
 * Record what tinker reads of a public repository into a fixture, so ground-truth tests run offline and always see the same files.
 *   npx tsx --env-file-if-exists=../.env scripts/record-repo.ts owner/repo [owner/repo ...]
 * Only the files the reader picks are stored (small configuration files), plus the paths that decide which folders are services.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { COMPOSE_FILE, K8S_FILE, MANIFEST } from '../src/modules/github/repo-evidence.ts';
import { createRepoReader } from '../src/modules/github/repo-reader.ts';

const dir = new URL('../test/ground-truth/snapshots/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const ref of process.argv.slice(2)) {
  const [owner, repo] = ref.split('/');
  const snap = await createRepoReader({ token: process.env['GITHUB_TOKEN'] })({ owner: owner!, repo: repo! });
  const keep = snap.paths.filter((p) => MANIFEST.test(p) || COMPOSE_FILE.test(p) || K8S_FILE.test(p) || /(?:^|\/)dockerfile$/i.test(p) || /\.tf$/.test(p));
  const out = { ...snap, paths: keep };
  writeFileSync(new URL(`${owner}__${repo}.json`, dir), `${JSON.stringify(out, null, 1)}\n`);
  console.log(`${ref}: ${Object.keys(snap.files).length} files, ${keep.length} paths kept`);
}
