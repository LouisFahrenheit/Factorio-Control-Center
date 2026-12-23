import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { FccConfigService } from '../config/fcc-config.service';
import type { PathsService } from '../config/paths.service';
import { CommandsCatalogService } from './commands-catalog.service';
import type {
  CommandsMergedDoc,
  CommandsTranslationsDoc,
} from './commands-catalog.merge';

describe('CommandsCatalogService', () => {
  let localeDir: string;
  let configLang: string;
  let service: CommandsCatalogService;

  beforeEach(() => {
    localeDir = mkdtempSync(join(tmpdir(), 'fcc-cmds-catalog-'));
    configLang = 'ru-RU';

    const pathsMock = { localeDir };
    const configMock = {
      get langCode() {
        return configLang;
      },
    };

    service = new CommandsCatalogService(
      pathsMock as unknown as PathsService,
      configMock as unknown as FccConfigService,
    );
  });

  afterEach(() => {
    rmSync(localeDir, { recursive: true, force: true });
  });

  it('normalizes language codes from explicit UI hint or config fallback', () => {
    expect(service.resolveLangCode('ru-RU')).toBe('ru');
    expect(service.resolveLangCode('EN_US')).toBe('en');
    expect(service.resolveLangCode('zh-CN')).toBe('zh');
    expect(service.resolveLangCode('de')).toBe('de');
    expect(service.resolveLangCode()).toBe('ru');

    configLang = 'en-GB';
    expect(service.resolveLangCode('')).toBe('en');
  });

  it('returns empty catalog on missing files and falls back to English when requested locale has no translations', () => {
    const emptyRead = service.read('ru');
    expect(emptyRead.ok).toBe(true);
    expect(emptyRead.lang).toBe('ru');
    expect(emptyRead.data).toEqual({ version: '2.0', categories: {} });

    writeFileSync(
      service.basePath(),
      JSON.stringify({
        version: '2.0',
        categories: {
          general: {
            commands: [{ id: 'save', command: '/server-save' }],
          },
        },
      }),
      'utf-8',
    );
    writeFileSync(
      service.translationsPath('en'),
      JSON.stringify({
        categories: { general: 'General' },
        commands: {
          save: { name: 'Save game', description: 'Trigger server save' },
        },
      }),
      'utf-8',
    );
    // Two-letter candidate fallback: de-DE resolves to de-de and finds server_commands_de.json
    writeFileSync(
      service.translationsPath('de'),
      JSON.stringify({
        categories: { general: 'Allgemein' },
        commands: {
          save: { name: 'Speichern', description: 'Spiel speichern' },
        },
      }),
      'utf-8',
    );
    const regionalRead = service.read('de-DE');
    expect(regionalRead.ok).toBe(true);
    expect(regionalRead.lang).toBe('de-de');
    expect(
      (regionalRead.data as CommandsMergedDoc).categories.general?.name,
    ).toBe('Allgemein');

    // Corrupt non-English file should be skipped and fall back to English
    writeFileSync(service.translationsPath('fr'), '{not-valid-json', 'utf-8');

    const fallbackRead = service.read('fr');
    expect(fallbackRead.ok).toBe(true);
    expect(fallbackRead.lang).toBe('fr');
    const merged = fallbackRead.data as CommandsMergedDoc;
    expect(merged.categories.general?.name).toBe('General');
    expect(merged.categories.general?.commands[0]?.name).toBe('Save game');
  });

  it('validates write input, splits base vs translations, and syncs other installed translation files', () => {
    expect(service.write(null, 'en')).toEqual({
      ok: false,
      error: 'expected_object',
    });
    expect(service.write(['bad'], 'en')).toEqual({
      ok: false,
      error: 'expected_object',
    });

    // Pre-existing Russian translation receives missing base category keys while keeping existing translations
    writeFileSync(
      service.translationsPath('ru'),
      JSON.stringify({
        categories: { general: 'Общие' },
        commands: {
          save: { name: 'Сохранить', description: 'Сохранить карту' },
        },
      }),
      'utf-8',
    );

    const writeRes = service.write(
      {
        version: '2.0',
        categories: {
          general: {
            name: 'General',
            commands: [
              {
                id: 'save',
                name: 'Save',
                description: 'Save map',
                command: '/server-save',
              },
            ],
          },
          moderation: {
            name: 'Moderation',
            commands: [
              {
                id: 'evolution',
                name: 'Evolution',
                description: 'Show evolution',
                command: '/evolution',
              },
            ],
          },
        },
      },
      'en',
    );

    expect(writeRes).toEqual({
      ok: true,
      path: service.basePath(),
      lang: 'en',
    });
    expect(existsSync(service.basePath())).toBe(true);
    expect(existsSync(service.translationsPath('en'))).toBe(true);

    const syncedRu = JSON.parse(
      readFileSync(service.translationsPath('ru'), 'utf-8'),
    ) as CommandsTranslationsDoc;
    expect(syncedRu.categories).toEqual({
      general: 'Общие',
      moderation: 'moderation',
    });
    expect(syncedRu.commands.save).toEqual({
      name: 'Сохранить',
      description: 'Сохранить карту',
    });
  });

  it('reads stock defaults from localeDir and writes user customizations strictly into commandsDir', () => {
    const customCommandsDir = mkdtempSync(join(tmpdir(), 'fcc-cmds-storage-'));
    try {
      writeFileSync(
        join(localeDir, 'server_commands.json'),
        JSON.stringify({
          version: '2.0',
          categories: {
            general: {
              commands: [{ id: 'save', command: '/server-save' }],
            },
          },
        }),
        'utf-8',
      );
      const stockEn = JSON.stringify({
        categories: { general: 'General' },
        commands: {
          save: { name: 'Save game', description: 'Trigger server save' },
        },
      });
      writeFileSync(
        join(localeDir, 'server_commands_en.json'),
        stockEn,
        'utf-8',
      );

      const splitService = new CommandsCatalogService(
        {
          localeDir,
          commandsDir: customCommandsDir,
        } as unknown as PathsService,
        { langCode: 'en' } as unknown as FccConfigService,
      );

      // Initial read comes from stock localeDir
      const initial = splitService.read('en');
      expect(initial.ok).toBe(true);
      expect(
        (initial.data as CommandsMergedDoc).categories.general?.commands[0]
          ?.command,
      ).toBe('/server-save');

      // Writing user customization writes into commandsDir without mutating localeDir
      const writeRes = splitService.write(
        {
          version: '2.0',
          categories: {
            general: {
              name: 'Custom General',
              commands: [
                {
                  id: 'save',
                  name: 'Custom Save',
                  description: 'Custom desc',
                  command: '/server-save-custom',
                },
              ],
            },
          },
        },
        'en',
      );
      expect(writeRes.ok).toBe(true);
      expect(existsSync(join(customCommandsDir, 'server_commands.json'))).toBe(
        true,
      );
      expect(
        existsSync(join(customCommandsDir, 'server_commands_en.json')),
      ).toBe(true);

      // Stock localeDir remains untouched
      expect(
        readFileSync(join(localeDir, 'server_commands_en.json'), 'utf-8'),
      ).toBe(stockEn);

      // Subsequent read loads customized catalog from commandsDir
      const customized = splitService.read('en');
      expect(
        (customized.data as CommandsMergedDoc).categories.general?.commands[0]
          ?.command,
      ).toBe('/server-save-custom');
    } finally {
      rmSync(customCommandsDir, { recursive: true, force: true });
    }
  });
});
