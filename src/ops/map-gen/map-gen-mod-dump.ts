import { Logger } from '@nestjs/common';
import AdmZip from 'adm-zip';
import { createHash, randomBytes } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { execFactorio } from '../factorio-exec';
import {
  type LocaleSections,
  loadFactorioLocaleSections,
  lookupLocaleString,
  modPackagePathsForInternalName,
  normalizeModUiLang,
  resolveModPackagePath,
} from '../mod-display-titles.util';
import { gameVersion, hasSpaceAge, safeJoin } from '../ops-utils';
import type {
  MapGenControlDef,
  MapGenPlanetDef,
  MapGenPresetDef,
} from './map-gen-catalog';

const BUILTIN_MODS = new Set([
  'base',
  'core',
  'elevated-rails',
  'quality',
  'space-age',
]);

interface RawControlMeta {
  id: string;
  category: MapGenControlDef['category'];
  richness: boolean;
  canBeDisabled: boolean;
  order: string;
  localisedName?: unknown;
  localisedDescription?: unknown;
  iconPath?: string;
}

interface RawPlanetMeta {
  id: string;
  order: string;
  controlIds: string[];
  localisedName?: unknown;
  iconPath?: string;
}

interface RawPresetMeta {
  id: string;
  order: string;
  isDefault: boolean;
  basicSettings?: Record<string, unknown>;
  advancedSettings?: Record<string, unknown>;
  localisedName?: unknown;
  localisedDescription?: unknown;
}

export interface ParsedModMapGenDump {
  planets: RawPlanetMeta[];
  presets: RawPresetMeta[];
  controls: Map<string, RawControlMeta>;
  planetIcons: Map<string, string>;
  controlIcons: Map<string, string>;
  iconByBucketAndName: Map<string, Map<string, string>>;
  entityIconByName: Map<string, string>;
  anyIconByName: Map<string, string>;
}

const dumpCache = new Map<string, ParsedModMapGenDump>();
const inFlightDumps = new Map<string, Promise<ParsedModMapGenDump | null>>();
const lastDumpErrors = new Map<string, string>();
const iconBufferCache = new Map<string, Buffer>();
const dumpLogger = new Logger('MapGenModDump');

const DUMP_CACHE_MAX = 16;
const ICON_CACHE_MAX = 256;
const MAX_INLINE_ICON_BYTES = 65_536;
const DUMP_DISK_CACHE_VERSION = 2;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function extractPrototypeIconPath(
  proto: Record<string, unknown>,
  allowSpriteFilename = false,
): string | undefined {
  if (typeof proto.icon === 'string' && proto.icon.trim()) {
    return proto.icon.trim();
  }
  if (Array.isArray(proto.icons)) {
    for (const entry of proto.icons) {
      if (entry && typeof entry === 'object') {
        const icon = (entry as Record<string, unknown>).icon;
        if (typeof icon === 'string' && icon.trim()) return icon.trim();
      }
    }
  }
  if (typeof proto.starmap_icon === 'string' && proto.starmap_icon.trim()) {
    return proto.starmap_icon.trim();
  }
  if (allowSpriteFilename) {
    if (typeof proto.filename === 'string' && proto.filename.trim()) {
      return proto.filename.trim();
    }
    if (Array.isArray(proto.layers)) {
      for (const layer of proto.layers) {
        if (layer && typeof layer === 'object') {
          const fn = (layer as Record<string, unknown>).filename;
          if (typeof fn === 'string' && fn.trim()) return fn.trim();
        }
      }
    }
  }
  return undefined;
}

function normalizeControlCategory(
  rawCategory: unknown,
): MapGenControlDef['category'] {
  if (
    rawCategory === 'resource' ||
    rawCategory === 'terrain' ||
    rawCategory === 'enemy' ||
    rawCategory === 'cliff'
  ) {
    return rawCategory;
  }
  return 'terrain';
}

const NON_ENTITY_ICON_BUCKETS = new Set([
  'autoplace-control',
  'planet',
  'space-location',
  'item',
  'fluid',
  'recipe',
  'technology',
  'tile',
  'virtual-signal',
  'item-group',
  'item-subgroup',
  'ammo-category',
  'fuel-category',
  'recipe-category',
  'module-category',
  'achievement',
  'tips-and-tricks-item',
]);

const ITEM_ICON_BUCKETS = [
  'item',
  'tool',
  'ammo',
  'capsule',
  'armor',
  'gun',
  'module',
  'repair-tool',
  'rail-planner',
  'item-with-entity-data',
  'spidertron-remote',
] as const;

function extractMinableResultName(
  proto: Record<string, unknown>,
): string | undefined {
  const minable = proto.minable;
  if (!minable || typeof minable !== 'object') return undefined;
  const m = minable as Record<string, unknown>;
  if (typeof m.result === 'string' && m.result.trim()) {
    return m.result.trim();
  }
  if (Array.isArray(m.results)) {
    for (const entry of m.results) {
      if (entry && typeof entry === 'object') {
        const name = (entry as Record<string, unknown>).name;
        if (typeof name === 'string' && name.trim()) return name.trim();
      } else if (
        Array.isArray(entry) &&
        typeof entry[0] === 'string' &&
        entry[0].trim()
      ) {
        return entry[0].trim();
      }
    }
  }
  return undefined;
}

export function parseFactorioDataRawForMapGen(
  rawRoot: Record<string, unknown>,
): ParsedModMapGenDump {
  const rawControls =
    rawRoot['autoplace-control'] &&
    typeof rawRoot['autoplace-control'] === 'object'
      ? (rawRoot['autoplace-control'] as Record<string, unknown>)
      : {};
  const rawPlanets =
    rawRoot.planet && typeof rawRoot.planet === 'object'
      ? (rawRoot.planet as Record<string, unknown>)
      : {};

  const iconByBucketAndName = new Map<string, Map<string, string>>();
  const entityIconByName = new Map<string, string>();
  const anyIconByName = new Map<string, string>();
  const autoplaceRefs: {
    controlId: string;
    isResource: boolean;
    directIcon?: string;
    minableResult?: string;
  }[] = [];

  for (const [bucket, bucketVal] of Object.entries(rawRoot)) {
    if (
      !bucketVal ||
      typeof bucketVal !== 'object' ||
      Array.isArray(bucketVal) ||
      bucket === 'autoplace-control'
    ) {
      continue;
    }
    if (bucket === 'utility-sprites') {
      const defSprites = (bucketVal as Record<string, unknown>).default;
      if (
        defSprites &&
        typeof defSprites === 'object' &&
        !Array.isArray(defSprites)
      ) {
        const utilMap = new Map<string, string>();
        for (const [spKey, spVal] of Object.entries(
          defSprites as Record<string, unknown>,
        )) {
          if (!spVal || typeof spVal !== 'object') continue;
          const spIcon = extractPrototypeIconPath(
            spVal as Record<string, unknown>,
            true,
          );
          if (spIcon) utilMap.set(spKey, spIcon);
        }
        if (utilMap.size > 0) {
          iconByBucketAndName.set('utility', utilMap);
        }
      }
      continue;
    }
    const bucketMap = new Map<string, string>();
    const isResource = bucket === 'resource';
    const isSpriteBucket = bucket === 'sprite';
    const isEntityBucket =
      !NON_ENTITY_ICON_BUCKETS.has(bucket) && !isSpriteBucket;

    for (const [protoKey, protoVal] of Object.entries(
      bucketVal as Record<string, unknown>,
    )) {
      if (!protoVal || typeof protoVal !== 'object') continue;
      const proto = protoVal as Record<string, unknown>;
      const protoName =
        typeof proto.name === 'string' && proto.name.trim()
          ? proto.name.trim()
          : protoKey;
      const icon = extractPrototypeIconPath(proto, isSpriteBucket);

      if (icon) {
        bucketMap.set(protoName, icon);
        if (protoKey !== protoName) bucketMap.set(protoKey, icon);
        if (
          isEntityBucket &&
          (isResource || !entityIconByName.has(protoName))
        ) {
          entityIconByName.set(protoName, icon);
        }
        if (!anyIconByName.has(protoName)) {
          anyIconByName.set(protoName, icon);
        }
      }

      const autoplace = proto.autoplace;
      if (autoplace && typeof autoplace === 'object') {
        const ctrlName = (autoplace as Record<string, unknown>).control;
        if (typeof ctrlName === 'string' && ctrlName.trim()) {
          autoplaceRefs.push({
            controlId: ctrlName.trim(),
            isResource,
            directIcon: icon,
            minableResult: extractMinableResultName(proto),
          });
        }
      }
    }

    if (bucketMap.size > 0) {
      iconByBucketAndName.set(bucket, bucketMap);
    }
  }

  const lookupItemOrFluidIcon = (name: string): string | undefined => {
    for (const b of ITEM_ICON_BUCKETS) {
      const hit = iconByBucketAndName.get(b)?.get(name);
      if (hit) return hit;
    }
    return iconByBucketAndName.get('fluid')?.get(name);
  };

  const autoplaceIconByControl = new Map<string, string>();
  for (const ref of autoplaceRefs) {
    const resolved =
      ref.directIcon ??
      (ref.minableResult
        ? lookupItemOrFluidIcon(ref.minableResult)
        : undefined);
    if (!resolved) continue;
    if (ref.isResource || !autoplaceIconByControl.has(ref.controlId)) {
      autoplaceIconByControl.set(ref.controlId, resolved);
    }
  }

  const controls = new Map<string, RawControlMeta>();
  const controlIcons = new Map<string, string>();

  for (const [key, val] of Object.entries(rawControls)) {
    if (!val || typeof val !== 'object') continue;
    const obj = val as Record<string, unknown>;
    if (obj.hidden === true) continue;
    const id =
      typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : key;
    const category = normalizeControlCategory(obj.category);
    const richness = Boolean(obj.richness);
    const canBeDisabled = obj.can_be_disabled !== false;
    const order = typeof obj.order === 'string' ? obj.order : '';

    const lookupByVariants = (idStr: string): string | undefined => {
      const variants = [
        idStr,
        idStr.replace(/_/g, '-'),
        idStr.replace(/-/g, '_'),
      ];
      for (const variant of variants) {
        const hit =
          iconByBucketAndName.get('resource')?.get(variant) ??
          lookupItemOrFluidIcon(variant) ??
          entityIconByName.get(variant) ??
          anyIconByName.get(variant);
        if (hit) return hit;
      }
      return undefined;
    };

    const iconPath =
      extractPrototypeIconPath(obj) ??
      autoplaceIconByControl.get(id) ??
      lookupByVariants(id);
    if (iconPath) controlIcons.set(id, iconPath);

    controls.set(id, {
      id,
      category,
      richness,
      canBeDisabled,
      order,
      localisedName: obj.localised_name,
      localisedDescription: obj.localised_description,
      iconPath,
    });
  }

  const planets: RawPlanetMeta[] = [];
  const planetIcons = new Map<string, string>();

  for (const [key, val] of Object.entries(rawPlanets)) {
    if (!val || typeof val !== 'object') continue;
    const obj = val as Record<string, unknown>;
    if (obj.hidden === true) continue;
    const mgs = obj.map_gen_settings;
    if (!mgs || typeof mgs !== 'object') continue;

    const id =
      typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : key;
    const order = typeof obj.order === 'string' ? obj.order : '';
    const ap = (mgs as Record<string, unknown>).autoplace_controls;
    const controlIds: string[] = [];
    if (ap && typeof ap === 'object') {
      for (const [ctrlId, ctrlVal] of Object.entries(
        ap as Record<string, unknown>,
      )) {
        if (ctrlVal && typeof ctrlVal === 'object' && controls.has(ctrlId)) {
          controlIds.push(ctrlId);
        }
      }
    }

    const iconPath = extractPrototypeIconPath(obj);
    if (iconPath) planetIcons.set(id, iconPath);

    planets.push({
      id,
      order,
      controlIds,
      localisedName: obj.localised_name,
      iconPath,
    });
  }

  if (planets.length === 0 && controls.size > 0) {
    planets.push({
      id: 'nauvis',
      order: 'a',
      controlIds: [...controls.keys()],
    });
  }

  planets.sort((a, b) => {
    const cmpOrder = a.order.localeCompare(b.order);
    if (cmpOrder !== 0) return cmpOrder;
    if (a.id === 'nauvis' && b.id !== 'nauvis') return -1;
    if (b.id === 'nauvis' && a.id !== 'nauvis') return 1;
    return a.id.localeCompare(b.id);
  });

  const presetMetaKeys = new Set([
    'type',
    'name',
    'order',
    'localised_name',
    'localised_description',
    'hidden',
  ]);
  const presets: RawPresetMeta[] = [];
  const rawPresetsContainer =
    rawRoot['map-gen-presets'] && typeof rawRoot['map-gen-presets'] === 'object'
      ? (rawRoot['map-gen-presets'] as Record<string, unknown>)
      : {};
  const seenPresetIds = new Set<string>();
  for (const containerVal of Object.values(rawPresetsContainer)) {
    if (
      !containerVal ||
      typeof containerVal !== 'object' ||
      Array.isArray(containerVal)
    ) {
      continue;
    }
    for (const [presetId, presetVal] of Object.entries(
      containerVal as Record<string, unknown>,
    )) {
      if (presetMetaKeys.has(presetId) || seenPresetIds.has(presetId)) continue;
      if (
        !presetVal ||
        typeof presetVal !== 'object' ||
        Array.isArray(presetVal)
      ) {
        continue;
      }
      const pObj = presetVal as Record<string, unknown>;
      if (pObj.hidden === true) continue;
      seenPresetIds.add(presetId);
      presets.push({
        id: presetId,
        order: typeof pObj.order === 'string' ? pObj.order : '',
        isDefault: presetId === 'default' || pObj.default === true,
        basicSettings:
          pObj.basic_settings &&
          typeof pObj.basic_settings === 'object' &&
          !Array.isArray(pObj.basic_settings)
            ? (pObj.basic_settings as Record<string, unknown>)
            : undefined,
        advancedSettings:
          pObj.advanced_settings &&
          typeof pObj.advanced_settings === 'object' &&
          !Array.isArray(pObj.advanced_settings)
            ? (pObj.advanced_settings as Record<string, unknown>)
            : undefined,
        localisedName: pObj.localised_name,
        localisedDescription: pObj.localised_description,
      });
    }
  }
  if (presets.length > 0 && !seenPresetIds.has('default')) {
    presets.unshift({ id: 'default', order: '', isDefault: true });
  }
  presets.sort((a, b) => {
    if (a.id === 'default' && b.id !== 'default') return -1;
    if (b.id === 'default' && a.id !== 'default') return 1;
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    const cmpOrder = a.order.localeCompare(b.order);
    return cmpOrder !== 0 ? cmpOrder : a.id.localeCompare(b.id);
  });

  return {
    planets,
    presets,
    controls,
    planetIcons,
    controlIcons,
    iconByBucketAndName,
    entityIconByName,
    anyIconByName,
  };
}

export function readEnabledThirdPartyMods(serverPath: string): string[] {
  const modsDir = join(serverPath, 'mods');
  if (!existsSync(modsDir)) return [];

  const disabled = new Set<string>();
  const listedEnabled: string[] = [];
  const seen = new Set<string>();

  const modListPath = join(modsDir, 'mod-list.json');
  if (existsSync(modListPath)) {
    try {
      const parsed = JSON.parse(readFileSync(modListPath, 'utf-8')) as {
        mods?: { name?: unknown; enabled?: unknown }[];
      };
      for (const row of parsed.mods || []) {
        const name = typeof row?.name === 'string' ? row.name.trim() : '';
        if (!name) continue;
        if (row.enabled === false) {
          disabled.add(name.toLowerCase());
          continue;
        }
        if (BUILTIN_MODS.has(name.toLowerCase())) continue;
        if (!seen.has(name.toLowerCase())) {
          seen.add(name.toLowerCase());
          listedEnabled.push(name);
        }
      }
    } catch {
      /* ignore */
    }
  }

  try {
    for (const entry of readdirSync(modsDir, { withFileTypes: true })) {
      if (
        entry.name === 'mod-list.json' ||
        entry.name === 'mod-settings.dat' ||
        entry.name.startsWith('.')
      ) {
        continue;
      }
      if (!entry.isDirectory() && !entry.name.toLowerCase().endsWith('.zip')) {
        continue;
      }
      const stem = entry.isDirectory()
        ? entry.name
        : entry.name.replace(/_\d+(\.\d+)*\.zip$/i, '').replace(/\.zip$/i, '');
      const name = stem.trim();
      const lower = name.toLowerCase();
      if (
        !name ||
        BUILTIN_MODS.has(lower) ||
        disabled.has(lower) ||
        seen.has(lower)
      ) {
        continue;
      }
      seen.add(lower);
      listedEnabled.push(name);
    }
  } catch {
    /* ignore */
  }

  return listedEnabled.filter(
    (mod) => modPackagePathsForInternalName(modsDir, mod).length > 0,
  );
}

export function modsStateFingerprint(
  serverPath: string,
  exe?: string | null,
): string {
  const customMods = readEnabledThirdPartyMods(serverPath);
  const spaceAge = hasSpaceAge(serverPath);
  const modsDir = join(serverPath, 'mods');
  const h = createHash('sha256');
  h.update(
    `${serverPath}|gv=${gameVersion(serverPath)}|sa=${spaceAge ? '1' : '0'}`,
  );
  if (exe && existsSync(exe)) {
    try {
      const st = statSync(exe);
      h.update(`|exe:${st.size}:${st.mtimeMs}`);
    } catch {
      /* ignore */
    }
  }
  for (const metaFile of ['mod-list.json', 'mod-settings.dat']) {
    const p = join(modsDir, metaFile);
    if (existsSync(p)) {
      try {
        const st = statSync(p);
        h.update(`|${metaFile}:${st.size}:${st.mtimeMs}`);
      } catch {
        /* ignore */
      }
    }
  }
  for (const mod of [...customMods].sort()) {
    const pkgs = modPackagePathsForInternalName(modsDir, mod);
    for (const pkg of pkgs) {
      try {
        const resolved = resolveModPackagePath(pkg);
        const st = statSync(resolved);
        h.update(`|mod:${mod}:${st.size}:${st.mtimeMs}`);
      } catch {
        h.update(`|mod:${mod}:missing`);
      }
    }
  }
  return h.digest('hex');
}

function humanizeFactorioId(id: string): string {
  return id
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function expandFactorioLocaleRichText(
  raw: string,
  active: LocaleSections,
  en: LocaleSections,
): string {
  if (!raw) return '';
  return raw
    .replace(/\\n/g, '\n')
    .replace(
      /__([A-Z_]+)__([^_\s]+(?:[-_][^_\s]+)*)__/g,
      (_m, kindRaw: string, targetId: string) => {
        const kind = kindRaw.toLowerCase();
        const secMap: Record<string, string> = {
          entity: 'entity-name',
          item: 'item-name',
          fluid: 'fluid-name',
          tile: 'tile-name',
          planet: 'space-location-name',
        };
        const sec = secMap[kind];
        if (sec) {
          const found =
            lookupLocaleString(active, sec, targetId) ||
            lookupLocaleString(en, sec, targetId);
          if (found) return found;
        }
        return (
          lookupLocaleString(active, 'entity-name', targetId) ||
          lookupLocaleString(active, 'item-name', targetId) ||
          lookupLocaleString(en, 'entity-name', targetId) ||
          lookupLocaleString(en, 'item-name', targetId) ||
          humanizeFactorioId(targetId)
        );
      },
    )
    .trim();
}

function cleanFactorioLocaleLabel(
  raw: string,
  active: LocaleSections,
  en: LocaleSections,
): string {
  const expanded = expandFactorioLocaleRichText(raw, active, en);
  if (!expanded) return '';
  return expanded
    .replace(/\[\/?(?:color|font)(?:=[^\]]*)?\]/gi, '')
    .replace(
      /\[(?:item|entity|fluid|tile|img|planet|space-location|virtual-signal|recipe|technology)=[^\]]*\]/gi,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveLocalisedValue(
  loc: unknown,
  active: LocaleSections,
  en: LocaleSections,
  depth = 0,
): string | undefined {
  if (depth > 5 || loc == null) return undefined;
  if (typeof loc === 'string') return loc;
  if (!Array.isArray(loc) || loc.length === 0) return undefined;
  const items = loc as unknown[];
  const head = items[0];
  if (typeof head !== 'string') return undefined;
  if (head === '') {
    const parts: string[] = [];
    for (let i = 1; i < items.length; i += 1) {
      const sub = resolveLocalisedValue(items[i], active, en, depth + 1);
      if (sub) parts.push(sub);
    }
    return parts.join('');
  }
  const dot = head.indexOf('.');
  if (dot <= 0) return undefined;
  const sec = head.slice(0, dot);
  const key = head.slice(dot + 1);
  let template =
    lookupLocaleString(active, sec, key) || lookupLocaleString(en, sec, key);
  if (!template) return undefined;
  for (let i = 1; i < items.length; i += 1) {
    const item = items[i];
    const fallback =
      typeof item === 'string' ||
      typeof item === 'number' ||
      typeof item === 'boolean'
        ? String(item)
        : '';
    const argVal =
      resolveLocalisedValue(item, active, en, depth + 1) ?? fallback;
    template = template.replace(new RegExp(`__${i}__`, 'g'), argVal);
  }
  return template;
}

function resolvePlanetDisplayName(
  planet: RawPlanetMeta,
  active: LocaleSections,
  en: LocaleSections,
): string {
  const fromProto = resolveLocalisedValue(planet.localisedName, active, en);
  const candidate =
    fromProto ||
    lookupLocaleString(active, 'space-location-name', planet.id) ||
    lookupLocaleString(active, 'planet-name', planet.id) ||
    lookupLocaleString(en, 'space-location-name', planet.id) ||
    lookupLocaleString(en, 'planet-name', planet.id) ||
    '';
  return (
    cleanFactorioLocaleLabel(candidate, active, en) ||
    humanizeFactorioId(planet.id)
  );
}

function lookupRichTextIcon(
  rawText: string,
  dump: ParsedModMapGenDump,
): string | undefined {
  if (!rawText) return undefined;
  const rx =
    /\[(item|entity|fluid|tile|recipe|virtual-signal|planet|space-location|img)=([^\]]+)\]/gi;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(rawText)) !== null) {
    let tagKind = match[1].toLowerCase();
    let tagId = match[2].split('|')[0].trim();
    if (!tagId) continue;

    if (tagKind === 'img') {
      if (/^__.+?__\/.+\.png$/i.test(tagId)) {
        return tagId;
      }
      const sepIdx = tagId.search(/[/.]/);
      if (sepIdx > 0) {
        tagKind = tagId.slice(0, sepIdx).toLowerCase();
        tagId = tagId.slice(sepIdx + 1).trim();
      }
    }

    if (tagKind === 'item') {
      for (const b of ITEM_ICON_BUCKETS) {
        const hit = dump.iconByBucketAndName.get(b)?.get(tagId);
        if (hit) return hit;
      }
    } else if (tagKind === 'entity') {
      const hit = dump.entityIconByName.get(tagId);
      if (hit) return hit;
    } else if (tagKind === 'planet' || tagKind === 'space-location') {
      const hit =
        dump.planetIcons.get(tagId) ??
        dump.iconByBucketAndName.get('planet')?.get(tagId) ??
        dump.iconByBucketAndName.get('space-location')?.get(tagId);
      if (hit) return hit;
    } else {
      const hit = dump.iconByBucketAndName.get(tagKind)?.get(tagId);
      if (hit) return hit;
    }

    const fallback = dump.anyIconByName.get(tagId);
    if (fallback) return fallback;
  }
  return undefined;
}

export function resolveRichTextIcon(
  rawRef: string,
  dump: ParsedModMapGenDump,
): string | undefined {
  const clean = String(rawRef || '').trim();
  if (!clean) return undefined;
  return (
    lookupRichTextIcon(`[img=${clean}]`, dump) ??
    lookupRichTextIcon(`[entity=${clean}]`, dump) ??
    lookupRichTextIcon(`[planet=${clean}]`, dump) ??
    dump.anyIconByName.get(clean)
  );
}

function rawControlDisplayCandidate(
  ctrl: RawControlMeta,
  active: LocaleSections,
  en: LocaleSections,
): string {
  const fromProto = resolveLocalisedValue(ctrl.localisedName, active, en);
  if (fromProto) return fromProto;
  const sections = [
    'autoplace-control-names',
    'entity-name',
    'item-name',
    'fluid-name',
    'tile-name',
    'decorative-name',
  ];
  for (const sec of sections) {
    const got = lookupLocaleString(active, sec, ctrl.id);
    if (got) return got;
  }
  for (const sec of sections) {
    const got = lookupLocaleString(en, sec, ctrl.id);
    if (got) return got;
  }
  return '';
}

function resolveControlDisplayName(
  ctrl: RawControlMeta,
  active: LocaleSections,
  en: LocaleSections,
): string {
  const candidate = rawControlDisplayCandidate(ctrl, active, en);
  return (
    cleanFactorioLocaleLabel(candidate, active, en) ||
    humanizeFactorioId(ctrl.id)
  );
}

function cleanDescriptionText(
  raw: string,
  active: LocaleSections,
  en: LocaleSections,
): string | undefined {
  if (!raw) return undefined;
  const lines = raw
    .replace(/\\n/g, '\n')
    .split(/\r?\n/)
    .map((line) => cleanFactorioLocaleLabel(line, active, en))
    .filter((line) => line && !/__\d+__/.test(line));
  return lines.length ? lines.join('\n') : undefined;
}

function resolveControlDescription(
  ctrl: RawControlMeta,
  active: LocaleSections,
  en: LocaleSections,
): string | undefined {
  const fromProto = resolveLocalisedValue(
    ctrl.localisedDescription,
    active,
    en,
  );
  if (fromProto) {
    return cleanDescriptionText(fromProto, active, en);
  }
  const sections = [
    'autoplace-control-descriptions',
    'entity-description',
    'space-location-description',
  ];
  for (const sec of sections) {
    const got = lookupLocaleString(active, sec, ctrl.id);
    if (got) return cleanDescriptionText(got, active, en);
  }
  for (const sec of sections) {
    const got = lookupLocaleString(en, sec, ctrl.id);
    if (got) return cleanDescriptionText(got, active, en);
  }
  return undefined;
}

function extractGuiMapGeneratorDescriptions(
  active: LocaleSections,
  en: LocaleSections,
): Record<string, string> {
  const out: Record<string, string> = {};
  const activeSec = active['gui-map-generator'] ?? {};
  const enSec = en['gui-map-generator'] ?? {};
  const keys = new Set([...Object.keys(enSec), ...Object.keys(activeSec)]);
  for (const key of keys) {
    if (!key.endsWith('-description')) continue;
    const raw =
      lookupLocaleString(active, 'gui-map-generator', key) ??
      lookupLocaleString(en, 'gui-map-generator', key);
    if (!raw) continue;
    const cleaned = cleanDescriptionText(raw, active, en);
    if (!cleaned) continue;
    out[key.slice(0, -'-description'.length)] = cleaned;
  }
  return out;
}

function resolvePresetDisplayName(
  preset: RawPresetMeta,
  active: LocaleSections,
  en: LocaleSections,
): string {
  const fromProto = resolveLocalisedValue(preset.localisedName, active, en);
  const candidate =
    fromProto ||
    lookupLocaleString(active, 'map-gen-preset-name', preset.id) ||
    lookupLocaleString(en, 'map-gen-preset-name', preset.id) ||
    '';
  return (
    expandFactorioLocaleRichText(candidate, active, en) ||
    humanizeFactorioId(preset.id)
  );
}

function resolvePresetDescription(
  preset: RawPresetMeta,
  active: LocaleSections,
  en: LocaleSections,
): string | undefined {
  const fromProto = resolveLocalisedValue(
    preset.localisedDescription,
    active,
    en,
  );
  const candidate =
    fromProto ||
    lookupLocaleString(active, 'map-gen-preset-description', preset.id) ||
    lookupLocaleString(en, 'map-gen-preset-description', preset.id) ||
    '';
  const resolved = expandFactorioLocaleRichText(candidate, active, en);
  return resolved || undefined;
}

function hydrateMissingControlIconsFromLocale(
  dump: ParsedModMapGenDump,
  active: LocaleSections,
  en: LocaleSections,
): void {
  for (const meta of dump.controls.values()) {
    if (meta.iconPath) continue;
    const rawCandidate = rawControlDisplayCandidate(meta, active, en);
    const richIcon = lookupRichTextIcon(rawCandidate, dump);
    if (richIcon) {
      meta.iconPath = richIcon;
      dump.controlIcons.set(meta.id, richIcon);
    }
  }
}

async function runFactorioDataRawDump(
  exe: string,
  serverPath: string,
  fp: string,
): Promise<ParsedModMapGenDump | null> {
  lastDumpErrors.delete(fp);
  let workDir = join(
    tmpdir(),
    `fcc-map-dump-${randomBytes(6).toString('hex')}`,
  );
  try {
    mkdirSync(workDir, { recursive: true });
  } catch {
    workDir = join(serverPath, '.fcc-map-dump', randomBytes(6).toString('hex'));
    mkdirSync(workDir, { recursive: true });
  }

  const configPath = join(workDir, 'config.ini');
  const modsDir = join(serverPath, 'mods');
  const dataDirPath = join(serverPath, 'data');
  const readDataValue = existsSync(dataDirPath)
    ? dataDirPath.replace(/\\/g, '/')
    : '__PATH__executable__/../../data';
  const startedAt = Date.now();

  try {
    const configIni = [
      '[path]',
      `read-data=${readDataValue}`,
      `write-data=${workDir.replace(/\\/g, '/')}`,
      '',
    ].join('\n');
    writeFileSync(configPath, configIni, 'utf-8');

    const args = ['--config', configPath, '--dump-data'];
    if (existsSync(modsDir)) {
      args.push('--mod-directory', modsDir);
    }

    await execFactorio(exe, args, serverPath, 120_000);

    let dumpFile = join(workDir, 'script-output', 'data-raw-dump.json');
    if (!existsSync(dumpFile)) {
      const fallback = join(serverPath, 'script-output', 'data-raw-dump.json');
      if (
        existsSync(fallback) &&
        statSync(fallback).mtimeMs >= startedAt - 1000
      ) {
        dumpFile = fallback;
      } else {
        dumpLogger.warn(
          `Factorio --dump-data finished without output at ${dumpFile} (serverPath=${serverPath})`,
        );
        return null;
      }
    }

    const parsed = JSON.parse(readFileSync(dumpFile, 'utf-8')) as Record<
      string,
      unknown
    >;
    const dump = parseFactorioDataRawForMapGen(parsed);
    const customMods = readEnabledThirdPartyMods(serverPath);
    const { active: enSections } = loadFactorioLocaleSections(
      modsDir,
      dataDirPath,
      customMods,
      'en',
    );
    hydrateMissingControlIconsFromLocale(dump, enSections, enSections);
    return dump;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    dumpLogger.warn(
      `Factorio --dump-data failed (serverPath=${serverPath}): ${msg}`,
    );
    if (msg && msg !== 'factorio_command_failed') {
      lastDumpErrors.set(fp, msg);
    }
    return null;
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export function getLastMapGenDumpError(
  exe: string | null,
  serverPath: string,
): string | undefined {
  if (!exe) return undefined;
  return lastDumpErrors.get(modsStateFingerprint(serverPath, exe));
}

interface SerializedMapGenDump {
  v: number;
  planets: RawPlanetMeta[];
  presets: RawPresetMeta[];
  controls: [string, RawControlMeta][];
  planetIcons: [string, string][];
  controlIcons: [string, string][];
  iconByBucketAndName: [string, [string, string][]][];
  entityIconByName: [string, string][];
  anyIconByName: [string, string][];
}

function diskDumpCachePath(serverPath: string, fp: string): string {
  return join(serverPath, '.fcc-map-dump', `${fp}.json`);
}

function readDiskDumpCache(
  serverPath: string,
  fp: string,
): ParsedModMapGenDump | null {
  const file = diskDumpCachePath(serverPath, fp);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(file, 'utf-8'),
    ) as Partial<SerializedMapGenDump>;
    if (
      !parsed ||
      parsed.v !== DUMP_DISK_CACHE_VERSION ||
      !Array.isArray(parsed.planets) ||
      !Array.isArray(parsed.presets) ||
      !Array.isArray(parsed.controls)
    ) {
      return null;
    }
    return {
      planets: parsed.planets,
      presets: parsed.presets,
      controls: new Map(parsed.controls),
      planetIcons: new Map(parsed.planetIcons ?? []),
      controlIcons: new Map(parsed.controlIcons ?? []),
      iconByBucketAndName: new Map(
        (parsed.iconByBucketAndName ?? []).map(([b, entries]) => [
          b,
          new Map(entries),
        ]),
      ),
      entityIconByName: new Map(parsed.entityIconByName ?? []),
      anyIconByName: new Map(parsed.anyIconByName ?? []),
    };
  } catch {
    return null;
  }
}

function writeDiskDumpCache(
  serverPath: string,
  fp: string,
  dump: ParsedModMapGenDump,
): void {
  const dumpParent = join(serverPath, '.fcc-map-dump');
  const fileName = `${fp}.json`;
  const target = join(dumpParent, fileName);
  try {
    mkdirSync(dumpParent, { recursive: true });
    for (const existing of readdirSync(dumpParent)) {
      if (existing.endsWith('.json') && existing !== fileName) {
        try {
          rmSync(join(dumpParent, existing), { force: true });
        } catch {
          /* ignore */
        }
      }
    }
    const payload: SerializedMapGenDump = {
      v: DUMP_DISK_CACHE_VERSION,
      planets: dump.planets,
      presets: dump.presets,
      controls: [...dump.controls.entries()],
      planetIcons: [...dump.planetIcons.entries()],
      controlIcons: [...dump.controlIcons.entries()],
      iconByBucketAndName: [...dump.iconByBucketAndName.entries()].map(
        ([b, m]) => [b, [...m.entries()]],
      ),
      entityIconByName: [...dump.entityIconByName.entries()],
      anyIconByName: [...dump.anyIconByName.entries()],
    };
    writeFileSync(target, JSON.stringify(payload), 'utf-8');
  } catch {
    /* ignore */
  }
}

function storeDumpInMemory(fp: string, dump: ParsedModMapGenDump): void {
  if (dumpCache.size >= DUMP_CACHE_MAX) {
    const oldestKey = dumpCache.keys().next().value as string | undefined;
    if (oldestKey) dumpCache.delete(oldestKey);
  }
  dumpCache.set(fp, dump);
}

export function getCachedModMapGenDump(
  exe: string | null,
  serverPath: string,
): ParsedModMapGenDump | null {
  const fp = modsStateFingerprint(serverPath, exe);
  const mem = dumpCache.get(fp);
  if (mem) return mem;
  if (!exe) return null;
  const disk = readDiskDumpCache(serverPath, fp);
  if (disk) {
    storeDumpInMemory(fp, disk);
    return disk;
  }
  return null;
}

export async function getModMapGenDump(
  exe: string | null,
  serverPath: string,
): Promise<ParsedModMapGenDump | null> {
  if (!exe) return null;

  const fp = modsStateFingerprint(serverPath, exe);
  const cached = dumpCache.get(fp);
  if (cached) return cached;

  const disk = readDiskDumpCache(serverPath, fp);
  if (disk) {
    storeDumpInMemory(fp, disk);
    return disk;
  }

  const inflight = inFlightDumps.get(fp);
  if (inflight) return inflight;

  const promise = runFactorioDataRawDump(exe, serverPath, fp).then((res) => {
    inFlightDumps.delete(fp);
    if (res) {
      storeDumpInMemory(fp, res);
      writeDiskDumpCache(serverPath, fp, res);
    }
    return res;
  });
  inFlightDumps.set(fp, promise);
  return promise;
}

export function readFactorioVirtualAssetPng(
  serverPath: string,
  virtualPath: string,
  zipCache?: Map<string, AdmZip>,
): Buffer | null {
  const cacheKey = `${serverPath}::${virtualPath}`;
  const hit = iconBufferCache.get(cacheKey);
  if (hit) {
    iconBufferCache.delete(cacheKey);
    iconBufferCache.set(cacheKey, hit);
    return hit;
  }

  const m = /^\/?__(.+?)__\/(.+)$/.exec(virtualPath.replace(/\\/g, '/').trim());
  if (!m) return null;
  const modName = m[1].trim();
  const relPath = m[2].trim();
  if (
    !modName ||
    !relPath ||
    relPath.includes('..') ||
    !relPath.toLowerCase().endsWith('.png')
  ) {
    return null;
  }

  let buf: Buffer | null = null;
  if (BUILTIN_MODS.has(modName.toLowerCase())) {
    const packCandidates =
      modName.toLowerCase() === 'space-age'
        ? ['space-age', 'space_age']
        : [modName];
    for (const packDir of packCandidates) {
      const packRoot = join(serverPath, 'data', packDir);
      const full = safeJoin(packRoot, relPath);
      if (full && existsSync(full)) {
        try {
          buf = readFileSync(full);
          break;
        } catch {
          buf = null;
        }
      }
    }
  }

  if (!buf) {
    const modsDir = join(serverPath, 'mods');
    for (const rawPkg of modPackagePathsForInternalName(modsDir, modName)) {
      const pkg = resolveModPackagePath(rawPkg);
      try {
        if (existsSync(pkg) && !pkg.toLowerCase().endsWith('.zip')) {
          const full = safeJoin(pkg, relPath);
          if (full && existsSync(full)) {
            buf = readFileSync(full);
            break;
          }
        } else if (pkg.toLowerCase().endsWith('.zip')) {
          let zip = zipCache?.get(pkg);
          if (!zip) {
            zip = new AdmZip(pkg);
            zipCache?.set(pkg, zip);
          }
          const normRel = relPath.replace(/^\/+/, '').toLowerCase();
          for (const entry of zip.getEntries()) {
            if (entry.isDirectory) continue;
            const entryNorm = entry.entryName.replace(/\\/g, '/');
            const slash = entryNorm.indexOf('/');
            const stripped =
              slash >= 0 ? entryNorm.slice(slash + 1) : entryNorm;
            if (
              entryNorm.toLowerCase() === normRel ||
              stripped.toLowerCase() === normRel
            ) {
              buf = entry.getData();
              break;
            }
          }
          if (buf) break;
        }
      } catch {
        /* ignore */
      }
    }
  }

  if (buf) {
    if (iconBufferCache.size >= ICON_CACHE_MAX) {
      const oldest = iconBufferCache.keys().next().value as string | undefined;
      if (oldest) iconBufferCache.delete(oldest);
    }
    iconBufferCache.set(cacheKey, buf);
  }
  return buf;
}

const BUNDLED_PLANET_ICONS: Readonly<Record<string, string>> = {
  nauvis: 'planets/nauvis.png',
  vulcanus: 'planets/vulcanus.png',
  gleba: 'planets/gleba.png',
  fulgora: 'planets/fulgora.png',
  aquilo: 'planets/aquilo.png',
};

const BUNDLED_CONTROL_ICONS: Readonly<Record<string, string>> = {
  coal: 'resources/coal.png',
  'copper-ore': 'resources/copper-ore.png',
  'iron-ore': 'resources/iron-ore.png',
  stone: 'resources/stone.png',
  'uranium-ore': 'resources/uranium-ore.png',
  'crude-oil': 'resources/crude-oil.png',
  vulcanus_coal: 'resources/vulcanus_coal.png',
  tungsten_ore: 'resources/tungsten_ore.png',
  calcite: 'resources/calcite.png',
  sulfuric_acid_geyser: 'resources/sulfuric_acid_geyser.png',
  gleba_stone: 'resources/gleba_stone.png',
  scrap: 'resources/scrap.png',
  lithium_brine: 'resources/lithium_brine.png',
  fluorine_vent: 'resources/fluorine_vent.png',
  aquilo_crude_oil: 'resources/aquilo_crude_oil.png',
};

function bundledMapGenAssetsRoot(): string {
  const root = String(process.env.FCC_ROOT_DIR || '').trim() || process.cwd();
  return resolve(root, 'public', 'assets', 'map-gen');
}

function bundledIconRelPath(
  kind: 'planet' | 'control' | 'rich',
  id: string,
): string | undefined {
  const clean = String(id || '').trim();
  if (!clean) return undefined;
  if (kind === 'planet') return BUNDLED_PLANET_ICONS[clean];
  if (kind === 'control') return BUNDLED_CONTROL_ICONS[clean];
  const tail = clean.includes('/')
    ? clean.slice(clean.lastIndexOf('/') + 1)
    : clean;
  return BUNDLED_PLANET_ICONS[tail] ?? BUNDLED_CONTROL_ICONS[tail];
}

export function resolveBundledMapGenIconUrl(
  kind: 'planet' | 'control',
  id: string,
): string | undefined {
  const rel = bundledIconRelPath(kind, id);
  if (!rel) return undefined;
  const full = safeJoin(bundledMapGenAssetsRoot(), rel);
  if (!full || !existsSync(full)) return undefined;
  return `/assets/map-gen/${rel}`;
}

export function readBundledMapGenIconPng(
  kind: 'planet' | 'control' | 'rich',
  id: string,
): Buffer | null {
  const rel = bundledIconRelPath(kind, id);
  if (!rel) return null;
  const full = safeJoin(bundledMapGenAssetsRoot(), rel);
  if (!full || !existsSync(full)) return null;
  try {
    return readFileSync(full);
  } catch {
    return null;
  }
}

export async function resolveDynamicSchemaForServer(opts: {
  exe: string | null;
  serverPath: string;
  instanceId: string;
  uiLang?: string;
}): Promise<{
  planets: MapGenPlanetDef[];
  presets: MapGenPresetDef[];
  guiDescriptions: Record<string, string>;
} | null> {
  const spaceAge = hasSpaceAge(opts.serverPath);
  const dump = await getModMapGenDump(opts.exe, opts.serverPath);
  if (!dump || dump.planets.length === 0) {
    return null;
  }

  const modsDir = join(opts.serverPath, 'mods');
  const dataDir = join(opts.serverPath, 'data');
  const customMods = readEnabledThirdPartyMods(opts.serverPath);
  const lang = normalizeModUiLang(opts.uiLang, 'en');
  const { active, en } = loadFactorioLocaleSections(
    modsDir,
    dataDir,
    customMods,
    lang,
  );
  hydrateMissingControlIconsFromLocale(dump, active, en);

  const instQuery = opts.instanceId
    ? `&instance_id=${encodeURIComponent(opts.instanceId)}`
    : '';

  const zipCache = new Map<string, AdmZip>();
  const resolveSchemaIconUrl = (
    kind: 'planet' | 'control',
    id: string,
    virtualPath: string,
  ): string => {
    const bundled = resolveBundledMapGenIconUrl(kind, id);
    if (bundled) {
      const m = /^\/?__(.+?)__\//.exec(virtualPath.replace(/\\/g, '/').trim());
      if (!m || BUILTIN_MODS.has(m[1].trim().toLowerCase())) {
        return bundled;
      }
    }
    const buf = readFactorioVirtualAssetPng(
      opts.serverPath,
      virtualPath,
      zipCache,
    );
    if (
      buf &&
      buf.length > PNG_MAGIC.length &&
      buf.length <= MAX_INLINE_ICON_BYTES &&
      buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)
    ) {
      return `data:image/png;base64,${buf.toString('base64')}`;
    }
    if (bundled) {
      return bundled;
    }
    return `/api/server/map-gen/icon?kind=${kind}&id=${encodeURIComponent(id)}${instQuery}`;
  };

  const planets = dump.planets.map((rawPlanet) => {
    const sortedControlIds = [...rawPlanet.controlIds].sort((a, b) => {
      const ca = dump.controls.get(a);
      const cb = dump.controls.get(b);
      const cmp = (ca?.order ?? '').localeCompare(cb?.order ?? '');
      return cmp !== 0 ? cmp : a.localeCompare(b);
    });

    const controls: MapGenControlDef[] = [];
    for (const ctrlId of sortedControlIds) {
      const meta = dump.controls.get(ctrlId);
      if (!meta) continue;
      const description = resolveControlDescription(meta, active, en);
      const def: MapGenControlDef = {
        id: meta.id,
        richness: meta.richness,
        category: meta.category,
        label: resolveControlDisplayName(meta, active, en),
        ...(description ? { description } : {}),
      };
      if (!meta.canBeDisabled) {
        def.canBeDisabled = false;
      }
      if (meta.iconPath) {
        def.iconUrl = resolveSchemaIconUrl('control', meta.id, meta.iconPath);
      } else {
        const bundled = resolveBundledMapGenIconUrl('control', meta.id);
        if (bundled) def.iconUrl = bundled;
      }
      controls.push(def);
    }

    const planetDef: MapGenPlanetDef = {
      id: rawPlanet.id,
      previewId: rawPlanet.id,
      spaceAge: spaceAge && rawPlanet.id !== 'nauvis',
      controls,
      label: resolvePlanetDisplayName(rawPlanet, active, en),
    };

    if (rawPlanet.iconPath) {
      planetDef.iconUrl = resolveSchemaIconUrl(
        'planet',
        rawPlanet.id,
        rawPlanet.iconPath,
      );
    } else {
      const bundled = resolveBundledMapGenIconUrl('planet', rawPlanet.id);
      if (bundled) planetDef.iconUrl = bundled;
    }

    return planetDef;
  });

  const presets: MapGenPresetDef[] = dump.presets.map((p) => {
    const description = resolvePresetDescription(p, active, en);
    return {
      id: p.id,
      label: resolvePresetDisplayName(p, active, en),
      ...(description ? { description } : {}),
      ...(p.basicSettings ? { basic_settings: p.basicSettings } : {}),
      ...(p.advancedSettings ? { advanced_settings: p.advancedSettings } : {}),
    };
  });

  return {
    planets,
    presets,
    guiDescriptions: extractGuiMapGeneratorDescriptions(active, en),
  };
}
