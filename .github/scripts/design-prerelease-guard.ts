// Fails while any tracked package.json takes yesid.design from anything but one exact stable release.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'resolutions'];
const RELEASE = /^https:\/\/github\.com\/yesid-dev\/yesid\.design\/releases\/download\/v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\/yesid-([a-z0-9._-]+)-\1\.tgz$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** An override or an alias can name a design package in its key, in its value or deep inside it. The content contract is not one. */
const isDesign = (name: string, value: unknown) => /@yesid\/(?!content-contract\b)|yesid\.design\/releases\//.test(`${name} ${JSON.stringify(value)}`);

/** What is wrong with these manifests (path to JSON text); empty when every design package is one exact stable release. */
export function checkManifests(manifests: Record<string, string>): string[] {
  const failures: string[] = [], versions = new Set<string>();
  for (const [file, text] of Object.entries(manifests)) {
    let manifest: unknown;
    try { manifest = JSON.parse(text); } catch { /* Reported below. */ }
    if (!isRecord(manifest)) { failures.push(`${file}: not a JSON object`); continue; }
    for (const field of FIELDS) for (const [name, value] of Object.entries(isRecord(manifest[field]) ? manifest[field] : {})) {
      if (!isDesign(name, value)) continue;
      const release = typeof value === 'string' ? RELEASE.exec(value) : null;
      if (!release || name !== `@yesid/${release[2]}`) failures.push(`${file}: ${field} ${name} is ${JSON.stringify(value)}, not an exact stable yesid.design release of that package`);
      else versions.add(release[1]!);
    }
  }
  if (versions.size > 1) failures.push(`Design packages must share one release, not ${[...versions].join(' and ')}`);
  return failures;
}

if (import.meta.main) {
  const files = execFileSync('git', ['ls-files', '-z', '--', 'package.json', '**/package.json'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const failures = files.length ? checkManifests(Object.fromEntries(files.map(file => [file, readFileSync(file, 'utf8')]))) : ['No tracked package.json'];
  console.info(failures.join('\n') || 'Design packages use one exact stable release');
  if (failures.length) { console.info('A pull request may try a release candidate, but merges only on the stable release.'); process.exitCode = 1; }
}
