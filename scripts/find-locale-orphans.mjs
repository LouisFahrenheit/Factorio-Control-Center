import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function collectFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist'].includes(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'locale') continue;
      collectFiles(p, out);
    } else if (
      /\.(ts|tsx|js|jsx|html|json|mjs)$/.test(ent.name) &&
      !/^server_(?:lang|commands)(?:_[a-z0-9_-]+)?\.json$/i.test(ent.name)
    ) {
      out.push(p);
    }
  }
  return out;
}

const files = [
  ...collectFiles(path.join(root, 'client')),
  ...collectFiles(path.join(root, 'src')),
  path.join(root, 'client/index.html'),
].filter((p) => fs.existsSync(p));

const blob = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

const DYNAMIC_PREFIXES = [
  'audit_event_',
  'audit_report_kind_',
  'maintenance_report_step_',
  'history_action_',
  'history_change_',
  'instances_status_',
  'maintenance_wd_',
  'lang_name_',
  'server_settings_field_',
  'server_settings_hint_',
  'server_settings_category_',
  'map_gen_section_',
  'map_gen_preset_',
  'map_gen_preview_color_',
  'map_gen_preview_tool_hint_',
  'map_gen_map_type_',
  'map_gen_control_',
  'map_gen_planet_',
  'map_gen_resource_',
  'web_error_',
  'web_role_',
  'web_tab_',
  'section_help_',
  'ui_theme_',
  'quality_',
  'mod_job_log_',
  'history_player_category_',
];

const discoveredDynamicPrefixes = new Set(
  DYNAMIC_PREFIXES.filter((prefix) => {
    const patterns = [
      `'${prefix}' +`,
      `"${prefix}" +`,
      `\`${prefix}\${`,
      `message_key: \`${prefix}`,
      `return \`${prefix}`,
      `key = '${prefix}`,
      `key = \`${prefix}`,
      `i18n: '${prefix}`,
    ];
    return patterns.some((p) => blob.includes(p));
  }),
);

for (const m of blob.matchAll(/\bt\(\s*`([a-z][a-z0-9]+_[a-z0-9_]+_)\$\{/g)) {
  discoveredDynamicPrefixes.add(m[1]);
}
for (const m of blob.matchAll(
  /\bt\(\s*(['"])([a-z][a-z0-9]+_[a-z0-9_]+_)\1\s*\+/g,
)) {
  discoveredDynamicPrefixes.add(m[2]);
}

function extractObjectStringValues(fileRel) {
  const p = path.join(root, fileRel);
  if (!fs.existsSync(p)) return [];
  const text = fs.readFileSync(p, 'utf8');
  return [...text.matchAll(/:\s*'([a-z][a-z0-9_]*)'/g)].map((m) => m[1]);
}

function extractModErrorTKeys(fileRel) {
  const p = path.join(root, fileRel);
  if (!fs.existsSync(p)) return [];
  const text = fs.readFileSync(p, 'utf8');
  return [...text.matchAll(/return t\('([a-z][a-z0-9_]*)'/g)].map((m) => m[1]);
}

function extractInstanceHelpKeys(fileRel) {
  const p = path.join(root, fileRel);
  if (!fs.existsSync(p)) return [];
  const text = fs.readFileSync(p, 'utf8');
  const out = [];
  for (const m of text.matchAll(/content\(\s*['"](\w+)['"]/g)) {
    const prefix = m[1];
    out.push(`${prefix}_help_title`, `${prefix}_help_intro`);
  }
  const sectionRe =
    /section\(\s*['"](\w+)['"]\s*,\s*['"](\w+)['"]\s*,\s*['"][^'"]+['"]\s*(?:,\s*(\d+))?\s*(?:,\s*(true|false))?\s*\)/g;
  for (const m of text.matchAll(sectionRe)) {
    const [, prefix, key, countRaw, tipRaw] = m;
    out.push(`${prefix}_help_${key}_title`, `${prefix}_help_${key}_text`);
    const bulletCount = Number(countRaw || 0);
    for (let i = 1; i <= bulletCount; i++) {
      out.push(`${prefix}_help_${key}_b${i}`);
    }
    if (tipRaw === 'true') {
      out.push(`${prefix}_help_${key}_tip`);
    }
  }
  return out;
}

const mappedKeys = new Set([
  ...extractObjectStringValues('client/src/lib/apiErrorUtils.ts'),
  ...extractObjectStringValues('client/src/lib/historyOpsUtils.ts'),
  ...extractObjectStringValues('client/src/lib/webUserUtils.ts'),
  ...extractObjectStringValues('client/src/hooks/useProgramSettings.ts'),
  ...extractObjectStringValues('client/src/lib/modErrorUtils.ts'),
  ...extractModErrorTKeys('client/src/lib/modErrorUtils.ts'),
  ...extractModErrorTKeys('client/src/lib/modpackUtils.ts'),
  ...extractModErrorTKeys('client/src/lib/modSettingsUtils.ts'),
  ...extractInstanceHelpKeys('client/src/lib/instanceHelpContent.ts'),
]);

for (const m of blob.matchAll(/error:\s*'([a-z][a-z0-9_]*)'/g))
  mappedKeys.add(m[1]);
for (const m of blob.matchAll(/throw new Error\('([a-z][a-z0-9_]*)'\)/g))
  mappedKeys.add(m[1]);
for (const m of blob.matchAll(
  /(?:\.line|logLine|formatLocale)\('([a-z][a-z0-9_]*)'/g,
))
  mappedKeys.add(m[1]);
for (const m of blob.matchAll(/message_key:\s*'([a-z][a-z0-9_]*)'/g))
  mappedKeys.add(m[1]);

function keyReferenced(k) {
  const literals = [
    `'${k}'`,
    `"${k}"`,
    `\`${k}\``,
    `data-i18n="${k}"`,
    `data-i18n='${k}'`,
    `data-i18n-placeholder="${k}"`,
    `data-i18n-title="${k}"`,
    `message_key: '${k}'`,
    `message_key: "${k}"`,
    `titleKey: '${k}'`,
    `introKey: '${k}'`,
    `textKey: '${k}'`,
    `.line('${k}'`,
    `.line("${k}"`,
    `logLine('${k}'`,
    `formatLocale('${k}'`,
    `formatLocale("${k}"`,
  ];
  if (literals.some((p) => blob.includes(p))) return true;
  if (mappedKeys.has(k)) return true;
  for (const prefix of discoveredDynamicPrefixes) {
    if (k.startsWith(prefix)) return true;
  }
  return false;
}

const localeDir = path.join(root, 'locale');
const LANG_FILE_RE = /^server_lang_([a-z]{2}(?:-[a-z0-9]{2,8})?)\.json$/i;
const enPath = path.join(localeDir, 'server_lang_en.json');
const en = JSON.parse(fs.readFileSync(enPath, 'utf8'));
const unused = Object.keys(en)
  .filter((k) => !keyReferenced(k))
  .sort();

const outPath = path.join(root, 'scripts/locale-orphan-keys.json');
const forceReport = process.argv.includes('--report');
const removeOrphans = process.argv.includes('--remove');

console.log('Orphan keys:', unused.length);

if ((unused.length > 0 && !removeOrphans) || forceReport) {
  fs.writeFileSync(
    outPath,
    JSON.stringify({ count: unused.length, keys: unused }, null, 2) + '\n',
  );
  console.log('Written to', outPath);
} else if (fs.existsSync(outPath)) {
  fs.unlinkSync(outPath);
}

if (removeOrphans) {
  const langFiles = fs
    .readdirSync(localeDir)
    .filter((f) => LANG_FILE_RE.test(f))
    .sort();

  for (const file of langFiles) {
    const filePath = path.join(localeDir, file);
    const dict = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    let removedInFile = 0;
    for (const k of unused) {
      if (k in dict) {
        delete dict[k];
        removedInFile++;
      }
    }
    if (removedInFile > 0) {
      fs.writeFileSync(filePath, JSON.stringify(dict, null, 2) + '\n', 'utf8');
    }
  }
  console.log(
    `Removed ${unused.length} orphan key(s) across ${langFiles.length} locale file(s): ${langFiles.join(', ')}`,
  );
} else {
  unused.forEach((k) => console.log(k));
}
