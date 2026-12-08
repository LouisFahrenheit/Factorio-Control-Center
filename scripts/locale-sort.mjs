import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localeDir = path.join(root, 'locale');

const enPath = path.join(localeDir, 'server_lang_en.json');
if (!fs.existsSync(enPath)) {
  console.error('Missing reference locale:', enPath);
  process.exit(1);
}

const langFiles = fs
  .readdirSync(localeDir)
  .filter((f) => /^server_lang_[a-z]{2}(?:-[a-z]+)?\.json$/i.test(f))
  .sort();

const enData = JSON.parse(fs.readFileSync(enPath, 'utf8'));
const canonicalKeys = Object.keys(enData).sort();

let changedCount = 0;

for (const file of langFiles) {
  const filePath = path.join(localeDir, file);
  const raw = fs.readFileSync(filePath, 'utf8');
  const data = JSON.parse(raw);

  // Preserve any extra keys at the end (sorted) so locale:sort never silently drops keys;
  // locale:check catches extra/missing keys separately.
  const canonicalSet = new Set(canonicalKeys);
  const extraKeys = Object.keys(data)
    .filter((k) => !canonicalSet.has(k))
    .sort();
  const orderedKeys = [...canonicalKeys.filter((k) => k in data), ...extraKeys];

  const sortedObj = {};
  for (const key of orderedKeys) {
    sortedObj[key] = data[key];
  }

  const next = JSON.stringify(sortedObj, null, 2) + '\n';
  if (next !== raw) {
    fs.writeFileSync(filePath, next, 'utf8');
    changedCount++;
    console.log(`${file}: sorted (${orderedKeys.length} keys)`);
  } else {
    console.log(`${file}: already sorted (${orderedKeys.length} keys)`);
  }
}

console.log(`Done. Updated ${changedCount} file(s).`);
