import { Injectable } from '@nestjs/common';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { PathsService } from '../config/paths.service';
import { FccConfigService } from '../config/fcc-config.service';
import { writeJsonFile } from '../common/json-store';
import { OpResult } from './ops-utils';
import {
  emptyBaseDoc,
  emptyTranslationsDoc,
  mergeCatalog,
  parseBaseDoc,
  parseTranslationsDoc,
  serializeBaseDoc,
  serializeTranslationsDoc,
  splitMergedCatalog,
  type CommandsBaseDoc,
  type CommandsTranslationsDoc,
} from './commands-catalog.merge';

@Injectable()
export class CommandsCatalogService {
  static readonly BASE_FILENAME = 'server_commands.json';

  constructor(
    private readonly paths: PathsService,
    private readonly config: FccConfigService,
  ) {}

  private customDir(): string {
    return this.paths.commandsDir || this.paths.localeDir;
  }

  private stockDir(): string {
    return this.paths.localeDir;
  }

  read(uiLang?: string): OpResult {
    const lang = this.resolveLangCode(uiLang);
    try {
      const base = this.loadBase();
      let translations = this.readTranslationsForLang(lang);
      if (this.isEmptyTranslations(translations) && lang !== 'en') {
        translations = this.readTranslationsForLang('en');
      }
      const data = mergeCatalog(base, translations);
      const customBase = this.basePath();
      const stockBase = this.stockBasePath();
      const resolvedPath = existsSync(customBase)
        ? customBase
        : existsSync(stockBase)
          ? stockBase
          : customBase;
      return {
        ok: true,
        path: resolvedPath,
        data,
        lang,
      };
    } catch (e: unknown) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  write(data: unknown, uiLang?: string): OpResult {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'expected_object' };
    }
    const lang = this.resolveLangCode(uiLang);
    try {
      const targetDir = this.customDir();
      mkdirSync(targetDir, { recursive: true });
      const { base: rawBase, translations: rawTranslations } =
        splitMergedCatalog(data);
      const base = serializeBaseDoc(rawBase);
      const activeTranslations = serializeTranslationsDoc(
        rawTranslations,
        base,
      );

      writeJsonFile(this.basePath(), base);
      writeJsonFile(this.translationsPath(lang), activeTranslations);

      for (const otherLang of this.listInstalledTranslationLangs()) {
        if (otherLang === lang) continue;
        const existing = this.readTranslationsForLang(otherLang);
        const synced = serializeTranslationsDoc(existing, base);
        writeJsonFile(this.translationsPath(otherLang), synced);
      }

      return { ok: true, path: this.basePath(), lang };
    } catch (e: unknown) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  basePath(): string {
    return join(this.customDir(), CommandsCatalogService.BASE_FILENAME);
  }

  stockBasePath(): string {
    return join(this.stockDir(), CommandsCatalogService.BASE_FILENAME);
  }

  translationsPath(langCode: string): string {
    return join(this.customDir(), this.translationsFilename(langCode));
  }

  translationsFilename(langCode: string): string {
    return `server_commands_${this.resolveLangCode(langCode)}.json`;
  }

  resolveLangCode(raw?: string): string {
    const ui = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/_/g, '-')
      .slice(0, 12);
    if (ui && /^[a-z]{2}(?:-[a-z0-9]{2,8})?$/.test(ui)) {
      if (ui.startsWith('ru')) return 'ru';
      if (ui.startsWith('en')) return 'en';
      if (ui.startsWith('zh')) return 'zh';
      return ui;
    }
    const cfg = String(this.config.langCode || 'en')
      .trim()
      .toLowerCase()
      .replace(/_/g, '-')
      .slice(0, 12);
    if (cfg.startsWith('ru')) return 'ru';
    if (cfg.startsWith('en')) return 'en';
    if (cfg.startsWith('zh')) return 'zh';
    return /^[a-z]{2}(?:-[a-z0-9]{2,8})?$/.test(cfg) ? cfg : 'en';
  }

  private loadBase(): CommandsBaseDoc {
    const customPath = this.basePath();
    if (existsSync(customPath)) {
      return parseBaseDoc(
        JSON.parse(readFileSync(customPath, 'utf-8')) as unknown,
      );
    }
    const stockPath = this.stockBasePath();
    if (stockPath !== customPath && existsSync(stockPath)) {
      return parseBaseDoc(
        JSON.parse(readFileSync(stockPath, 'utf-8')) as unknown,
      );
    }
    return emptyBaseDoc();
  }

  private readTranslationsForLang(langCode: string): CommandsTranslationsDoc {
    for (const p of this.translationFileCandidates(langCode)) {
      if (!existsSync(p)) continue;
      try {
        return parseTranslationsDoc(
          JSON.parse(readFileSync(p, 'utf-8')) as unknown,
        );
      } catch {
        continue;
      }
    }
    return emptyTranslationsDoc();
  }

  private translationFileCandidates(langCode: string): string[] {
    const c = this.resolveLangCode(langCode);
    const names = [`server_commands_${c}.json`];
    if (c.length > 2) {
      names.push(`server_commands_${c.slice(0, 2)}.json`);
    }

    const dirs = [this.customDir()];
    const stock = this.stockDir();
    if (stock && stock !== dirs[0]) {
      dirs.push(stock);
    }

    const seen = new Set<string>();
    const out: string[] = [];
    for (const dir of dirs) {
      for (const name of names) {
        const full = join(dir, name);
        if (!seen.has(full)) {
          seen.add(full);
          out.push(full);
        }
      }
    }
    return out;
  }

  private listInstalledTranslationLangs(): string[] {
    const codes = new Set<string>();
    const dirs = [this.customDir()];
    const stock = this.stockDir();
    if (stock && stock !== dirs[0]) {
      dirs.push(stock);
    }
    for (const dir of dirs) {
      try {
        if (!existsSync(dir)) continue;
        for (const f of readdirSync(dir)) {
          const lang = this.langCodeFromTranslationFilename(f);
          if (lang) codes.add(lang);
        }
      } catch {
        /* ignore */
      }
    }
    if (!codes.size) codes.add('en');
    return [...codes].sort();
  }

  private langCodeFromTranslationFilename(file: string): string | null {
    const m = /^server_commands_([a-z]{2}(?:-[a-z0-9]{2,8})?)\.json$/i.exec(
      file,
    );
    return m?.[1]?.toLowerCase() ?? null;
  }

  private isEmptyTranslations(doc: CommandsTranslationsDoc): boolean {
    return (
      !Object.keys(doc.categories).length && !Object.keys(doc.commands).length
    );
  }
}
