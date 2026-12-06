import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  factorioLocaleCandidates,
  loadFactorioLocaleSections,
  lookupLocaleString,
} from './mod-display-titles.util';

describe('mod-display-titles Chinese locale resolution', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fcc-mod-locale-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('maps zh UI codes to Factorio zh-cn candidates', () => {
    expect(factorioLocaleCandidates('zh')).toEqual(['zh-cn', 'zh']);
    expect(factorioLocaleCandidates('zh-CN')).toEqual(['zh-cn', 'zh']);
    expect(factorioLocaleCandidates('zh-TW')).toEqual(['zh-tw', 'zh-cn', 'zh']);
  });

  it('loads Factorio zh-CN locale folders when UI language is zh', () => {
    const dataDir = join(root, 'data');
    const modsDir = join(root, 'mods');
    mkdirSync(join(dataDir, 'base', 'locale', 'en'), { recursive: true });
    mkdirSync(join(dataDir, 'base', 'locale', 'zh-CN'), { recursive: true });
    mkdirSync(join(modsDir, 'sample-mod_1.0.0', 'locale', 'en'), {
      recursive: true,
    });
    mkdirSync(join(modsDir, 'sample-mod_1.0.0', 'locale', 'zh-CN'), {
      recursive: true,
    });

    writeFileSync(
      join(dataDir, 'base', 'locale', 'en', 'base.cfg'),
      '[technology-name]\nautomation=Automation\n',
      'utf-8',
    );
    writeFileSync(
      join(dataDir, 'base', 'locale', 'zh-CN', 'base.cfg'),
      '[technology-name]\nautomation=自动化\n',
      'utf-8',
    );
    writeFileSync(
      join(modsDir, 'sample-mod_1.0.0', 'locale', 'en', 'mod.cfg'),
      '[mod-name]\nsample-mod=Sample Mod\n',
      'utf-8',
    );
    writeFileSync(
      join(modsDir, 'sample-mod_1.0.0', 'locale', 'zh-CN', 'mod.cfg'),
      '[mod-name]\nsample-mod=示例模组\n',
      'utf-8',
    );

    const { active, en } = loadFactorioLocaleSections(
      modsDir,
      dataDir,
      ['sample-mod'],
      'zh',
    );

    expect(lookupLocaleString(en, 'technology-name', 'automation')).toBe(
      'Automation',
    );
    expect(lookupLocaleString(active, 'technology-name', 'automation')).toBe(
      '自动化',
    );
    expect(lookupLocaleString(active, 'mod-name', 'sample-mod')).toBe(
      '示例模组',
    );
  });
});
