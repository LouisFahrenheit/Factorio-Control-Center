import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localeDir = path.join(root, 'locale');

const LANG_FILE_RE = /^server_lang_([a-z]{2}(?:-[a-z0-9]{2,8})?)\.json$/i;
const COMMANDS_FILE_RE =
  /^server_commands_([a-z]{2}(?:-[a-z0-9]{2,8})?)\.json$/i;

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

const enPath = path.join(localeDir, 'server_lang_en.json');
if (!fs.existsSync(enPath)) {
  console.error('Missing reference locale:', enPath);
  process.exit(1);
}

const enRawKeys = Object.keys(readJson(enPath));
const enKeys = [...enRawKeys].sort();
const enSet = new Set(enKeys);
let failed = false;

const enUnsorted = enRawKeys.some((k, i) => k !== enKeys[i]);
if (enUnsorted) {
  failed = true;
  console.error(
    '\nserver_lang_en.json: keys are not sorted alphabetically (run "npm run locale:sort").',
  );
}

const allDirFiles = fs.readdirSync(localeDir);
const langFiles = allDirFiles.filter((f) => LANG_FILE_RE.test(f)).sort();

for (const file of langFiles) {
  if (file.toLowerCase() === 'server_lang_en.json') continue;
  const rawKeys = Object.keys(readJson(path.join(localeDir, file)));
  const keys = [...rawKeys].sort();
  const keySet = new Set(keys);
  const missing = enKeys.filter((k) => !keySet.has(k));
  const extra = keys.filter((k) => !enSet.has(k));
  const outOfOrder =
    !missing.length &&
    !extra.length &&
    rawKeys.some((k, i) => k !== enRawKeys[i]);
  if (missing.length || extra.length || outOfOrder) {
    failed = true;
    console.error(`\n${file}:`);
    if (missing.length) {
      console.error(`  missing ${missing.length} key(s) from en:`);
      missing.slice(0, 20).forEach((k) => console.error(`    - ${k}`));
      if (missing.length > 20)
        console.error(`    ... and ${missing.length - 20} more`);
    }
    if (extra.length) {
      console.error(`  extra ${extra.length} key(s) not in en:`);
      extra.slice(0, 20).forEach((k) => console.error(`    + ${k}`));
      if (extra.length > 20)
        console.error(`    ... and ${extra.length - 20} more`);
    }
    if (outOfOrder) {
      console.error(
        '  key order does not match server_lang_en.json (run "npm run locale:sort").',
      );
    }
  } else {
    console.log(`${file}: OK (${keys.length} keys)`);
  }
}

console.log(
  `Reference en: ${enKeys.length} keys, ${Math.max(0, langFiles.length - 1)} translation file(s) checked`,
);

// Also check all server_commands_<lang>.json files against server_commands.json
const commandsBasePath = path.join(localeDir, 'server_commands.json');
if (fs.existsSync(commandsBasePath)) {
  const baseCommandsDoc = readJson(commandsBasePath);
  const baseCategories = Object.keys(baseCommandsDoc.categories || {});
  const baseCatSet = new Set(baseCategories);
  const baseCommandIds = [];
  for (const cat of Object.values(baseCommandsDoc.categories || {})) {
    for (const cmd of cat?.commands || []) {
      if (cmd?.id) baseCommandIds.push(String(cmd.id));
    }
  }
  const baseCmdSet = new Set(baseCommandIds);

  const cmdFiles = allDirFiles.filter((f) => COMMANDS_FILE_RE.test(f)).sort();
  for (const file of cmdFiles) {
    const doc = readJson(path.join(localeDir, file));
    const catKeys = Object.keys(doc.categories || {});
    const cmdKeys = Object.keys(doc.commands || {});
    const missingCats = baseCategories.filter((k) => !catKeys.includes(k));
    const extraCats = catKeys.filter((k) => !baseCatSet.has(k));
    const missingCmds = baseCommandIds.filter((k) => !cmdKeys.includes(k));
    const extraCmds = cmdKeys.filter((k) => !baseCmdSet.has(k));

    if (
      missingCats.length ||
      extraCats.length ||
      missingCmds.length ||
      extraCmds.length
    ) {
      failed = true;
      console.error(`\n${file}:`);
      if (missingCats.length) {
        console.error(
          `  missing category translation(s): ${missingCats.join(', ')}`,
        );
      }
      if (extraCats.length) {
        console.error(
          `  extra category translation(s): ${extraCats.join(', ')}`,
        );
      }
      if (missingCmds.length) {
        console.error(
          `  missing command translation(s): ${missingCmds.join(', ')}`,
        );
      }
      if (extraCmds.length) {
        console.error(
          `  extra command translation(s): ${extraCmds.join(', ')}`,
        );
      }
    } else {
      console.log(
        `${file}: OK (${catKeys.length} categories, ${cmdKeys.length} commands)`,
      );
    }
  }
}

if (failed) {
  console.error(
    '\nLocale sync check failed. Translation files must stay synchronized with server_lang_en.json and server_commands.json.',
  );
  process.exit(1);
}

console.log('Locale sync check passed.');
