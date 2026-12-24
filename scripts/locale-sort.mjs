import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localeDir = path.join(root, 'locale');

const LANG_FILE_RE = /^server_lang_([a-z]{2}(?:-[a-z0-9]{2,8})?)\.json$/i;
const COMMANDS_FILE_RE =
  /^server_commands_([a-z]{2}(?:-[a-z0-9]{2,8})?)\.json$/i;

const enPath = path.join(localeDir, 'server_lang_en.json');
if (!fs.existsSync(enPath)) {
  console.error('Missing reference locale:', enPath);
  process.exit(1);
}

const allDirFiles = fs.readdirSync(localeDir);
const langFiles = allDirFiles.filter((f) => LANG_FILE_RE.test(f)).sort();

const enData = JSON.parse(fs.readFileSync(enPath, 'utf8'));
const canonicalKeys = Object.keys(enData).sort();
const canonicalSet = new Set(canonicalKeys);

let changedCount = 0;

for (const file of langFiles) {
  const filePath = path.join(localeDir, file);
  const raw = fs.readFileSync(filePath, 'utf8');
  const data = JSON.parse(raw);

  // Preserve any extra keys at the end (sorted) so locale:sort never silently drops keys;
  // locale:check catches extra/missing keys separately.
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

const commandsBasePath = path.join(localeDir, 'server_commands.json');
if (fs.existsSync(commandsBasePath)) {
  const baseDoc = JSON.parse(fs.readFileSync(commandsBasePath, 'utf8'));
  const baseCats = Object.keys(baseDoc.categories || {});
  const baseCatSet = new Set(baseCats);
  const baseCmds = [];
  for (const cat of Object.values(baseDoc.categories || {})) {
    for (const cmd of cat?.commands || []) {
      if (cmd?.id) baseCmds.push(String(cmd.id));
    }
  }
  const baseCmdSet = new Set(baseCmds);

  const cmdFiles = allDirFiles.filter((f) => COMMANDS_FILE_RE.test(f)).sort();
  for (const file of cmdFiles) {
    const filePath = path.join(localeDir, file);
    const raw = fs.readFileSync(filePath, 'utf8');
    const doc = JSON.parse(raw);
    const srcCats = doc.categories || {};
    const srcCmds = doc.commands || {};

    const orderedCats = [
      ...baseCats.filter((k) => k in srcCats),
      ...Object.keys(srcCats)
        .filter((k) => !baseCatSet.has(k))
        .sort(),
    ];
    const orderedCmds = [
      ...baseCmds.filter((k) => k in srcCmds),
      ...Object.keys(srcCmds)
        .filter((k) => !baseCmdSet.has(k))
        .sort(),
    ];

    const sortedDoc = {
      categories: Object.fromEntries(orderedCats.map((k) => [k, srcCats[k]])),
      commands: Object.fromEntries(orderedCmds.map((k) => [k, srcCmds[k]])),
    };
    const next = JSON.stringify(sortedDoc, null, 2) + '\n';
    if (next !== raw) {
      fs.writeFileSync(filePath, next, 'utf8');
      changedCount++;
      console.log(`${file}: sorted`);
    } else {
      console.log(`${file}: already sorted`);
    }
  }
}

console.log(`Done. Updated ${changedCount} file(s).`);
