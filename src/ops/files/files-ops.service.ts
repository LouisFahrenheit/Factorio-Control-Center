import { Injectable } from '@nestjs/common';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { FccConfigService } from '../../config/fcc-config.service';
import { InstancesService } from '../../instances/instances.service';
import { RuntimeService } from '../runtime.service';
import { InstancePropagateService } from '../instance-propagate.service';
import {
  ModSettings,
  buildDefaultModSettingsJson,
  isValidModSettingsBuffer,
  modSettingsFromJson,
  modSettingsToJsonText,
} from '../factorio-data-codec';
import {
  OpResult,
  ensureServerSettingsFile,
  ensureServerSettingsOptionsFromWebPanel,
  gameVersion,
  isErrorResult,
  readJsonPath,
  selectedInstance,
  writeJsonPath,
} from '../ops-utils';
import { diffJsonObjects } from '../../common/json-diff.util';
import { ensureBanlistFile } from '../../common/banlist.util';
import { validateBanPlayer } from '../../common/ban-sanitize';
import { safeStr, safeTrim } from '../../common/trim.util';
import { panelTimestamp } from '../../common/datetime.util';
import { ModSettingsSchemaService } from './mod-settings-schema.service';
import { ModPortalService } from '../mod-portal/mod-portal.service';

interface ModSettingsJsonDoc {
  data?: Record<string, Record<string, { value?: unknown }>>;
  [key: string]: unknown;
}

const MOD_SETTINGS_MAX_BYTES = 32 * 1024 * 1024;
const REDACTED_SECRET_MASK = '********';
const SERVER_SETTINGS_ADMIN_SECRET_KEYS = [
  'token',
  'service-token',
  'password',
  'admin_password',
] as const;

@Injectable()
export class FilesOpsService {
  constructor(
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly propagate: InstancePropagateService,
    private readonly modSettingsSchema: ModSettingsSchemaService,
    private readonly config: FccConfigService,
    private readonly portal: ModPortalService,
  ) {}

  readServerSettings(actorIsAdmin = true): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    const res = readJsonPath(sel.pm.serverSettings);
    if (
      actorIsAdmin ||
      res.ok === false ||
      !res.data ||
      typeof res.data !== 'object' ||
      Array.isArray(res.data)
    ) {
      return res;
    }
    const redacted: Record<string, unknown> = {
      ...(res.data as Record<string, unknown>),
    };
    for (const secretKey of SERVER_SETTINGS_ADMIN_SECRET_KEYS) {
      if (secretKey in redacted && safeTrim(redacted[secretKey])) {
        redacted[secretKey] = REDACTED_SECRET_MASK;
      }
    }
    return { ...res, data: redacted };
  }

  writeServerSettings(data: unknown, actorIsAdmin = true): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    if (!data || typeof data !== 'object' || Array.isArray(data))
      return { ok: false, error: 'invalid_data' };
    const beforeRes = readJsonPath(sel.pm.serverSettings);
    const before =
      beforeRes.ok &&
      beforeRes.data &&
      typeof beforeRes.data === 'object' &&
      !Array.isArray(beforeRes.data)
        ? (beforeRes.data as Record<string, unknown>)
        : {};
    const normalized = { ...(data as Record<string, unknown>) };
    if (!actorIsAdmin) {
      for (const secretKey of SERVER_SETTINGS_ADMIN_SECRET_KEYS) {
        if (
          normalized[secretKey] === REDACTED_SECRET_MASK ||
          normalized[secretKey] === undefined
        ) {
          if (secretKey in before) {
            normalized[secretKey] = before[secretKey];
          } else {
            delete normalized[secretKey];
          }
        }
      }
    }
    normalized.game_password =
      normalized.game_password == null ||
      typeof normalized.game_password === 'boolean'
        ? ''
        : safeStr(normalized.game_password);
    const token = safeTrim(normalized.token);
    const password = safeTrim(normalized.password);
    const vis = normalized.visibility as Record<string, unknown> | undefined;
    if (token && password)
      return {
        ok: false,
        error: 'server_settings_error_token_password_exclusive',
      };
    if (vis?.public && !token && !password)
      return { ok: false, error: 'server_settings_error_public_needs_auth' };
    const changes = diffJsonObjects(before, normalized);
    const written = writeJsonPath(sel.pm.serverSettings, normalized);
    if (written.ok === false) return written;
    this.portal.clearVerifyCache();
    return { ...written, settings_changes: changes };
  }

  createServerSettingsFromExample(): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    const ensured = ensureServerSettingsFile(
      sel.item.serverPath,
      ensureServerSettingsOptionsFromWebPanel(this.config.webPanel),
      true,
    );
    if (!ensured.ok) return { ok: false, error: 'missing_server_settings' };
    return {
      ok: true,
      path: ensured.path,
      existed: !ensured.created,
    };
  }

  readModList(): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    return readJsonPath(sel.pm.modList);
  }

  writeModList(data: unknown): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    return writeJsonPath(sel.pm.modList, data);
  }

  readAdminList(): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    return readJsonPath(sel.pm.adminList);
  }

  async writeAdminList(
    data: unknown,
    clear = false,
    actor = 'Web',
    actorIsAdmin = true,
  ): Promise<OpResult> {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;

    const deltaObj =
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      ('add' in data || 'remove' in data)
        ? (data as { add?: unknown; remove?: unknown })
        : null;
    if (!Array.isArray(data) && !deltaObj) {
      return { ok: false, error: 'invalid_data' };
    }

    // With admin sync on, a change here is promoted on every other server too,
    // so it must not be allowed for users scoped to a subset of servers.
    if (!actorIsAdmin && this.config.webPanel.sync_admins_across_instances) {
      return { ok: false, error: 'admin_required_for_synced_admins' };
    }

    const oldList = existsSync(sel.pm.adminList)
      ? (readJsonPath(sel.pm.adminList).data as string[])
      : [];
    const safeOld = Array.isArray(oldList)
      ? oldList.map((x) => String(x || '').trim()).filter(Boolean)
      : [];

    let names: string[];
    let toPromote: string[];
    let toDemote: string[];
    let propagatePromote: string[] = [];
    let propagateDemote: string[] = [];
    const isDelta = deltaObj !== null;

    if (deltaObj) {
      if ('add' in deltaObj && deltaObj.add !== undefined) {
        const target =
          typeof deltaObj.add === 'string' ? deltaObj.add.trim() : '';
        if (!target || validateBanPlayer(target).error) {
          return { ok: false, error: 'invalid_ban_player' };
        }
        const exists = safeOld.some(
          (x) => x.toLowerCase() === target.toLowerCase(),
        );
        names = exists ? safeOld : [...safeOld, target];
        toPromote = exists ? [] : [target];
        toDemote = [];
        propagatePromote = [target];
      } else {
        const target =
          typeof deltaObj.remove === 'string' ? deltaObj.remove.trim() : '';
        if (!target || validateBanPlayer(target).error) {
          return { ok: false, error: 'invalid_ban_player' };
        }
        const matched = safeOld.filter(
          (x) => x.toLowerCase() === target.toLowerCase(),
        );
        names = safeOld.filter((x) => x.toLowerCase() !== target.toLowerCase());
        toPromote = [];
        toDemote = matched.length > 0 ? matched : [target];
        propagateDemote = toDemote;
      }
    } else {
      const rawArr = data as unknown[];
      const deduped: string[] = [];
      const seenLower = new Set<string>();
      for (const item of rawArr) {
        const clean =
          typeof item === 'string' || typeof item === 'number'
            ? String(item).trim()
            : '';
        if (!clean) continue;
        if (validateBanPlayer(clean).error) {
          return { ok: false, error: 'invalid_ban_player' };
        }
        const lower = clean.toLowerCase();
        if (!seenLower.has(lower)) {
          seenLower.add(lower);
          deduped.push(clean);
        }
      }
      names = deduped;
      const oldLowerSet = new Set(safeOld.map((x) => x.toLowerCase()));
      const newLowerSet = new Set(names.map((x) => x.toLowerCase()));
      toPromote = names.filter((n) => !oldLowerSet.has(n.toLowerCase()));
      toDemote = safeOld.filter((n) => !newLowerSet.has(n.toLowerCase()));
    }

    const running = this.runtime.isRunning(sel.item.id);
    if (running) {
      for (const name of toPromote) {
        const res = await this.runtime.rconExec(
          sel.item.id,
          `/promote ${name}`,
        );
        if (!res.ok)
          return { ok: false, error: String(res.error || 'rcon_failed') };
      }
      for (const name of toDemote) {
        const res = await this.runtime.rconExec(sel.item.id, `/demote ${name}`);
        if (!res.ok)
          return { ok: false, error: String(res.error || 'rcon_failed') };
      }
      const written = writeJsonPath(sel.pm.adminList, names);
      if (written.ok === false) return written;
      this.recordAdminHistory(
        sel.item.serverPath,
        toPromote,
        toDemote,
        clear,
        actor,
      );
      if (isDelta) {
        await this.propagate.propagateAdminDelta(
          sel.item.id,
          propagatePromote,
          propagateDemote,
        );
      } else {
        await this.propagate.propagateAdminList(sel.item.id, names);
      }
      return {
        ok: true,
        runtime: true,
        promoted: toPromote,
        demoted: toDemote,
      };
    }

    const res = writeJsonPath(sel.pm.adminList, names);
    if (res.ok === false) return res;
    this.recordAdminHistory(
      sel.item.serverPath,
      toPromote,
      toDemote,
      clear,
      actor,
    );
    if (isDelta) {
      await this.propagate.propagateAdminDelta(
        sel.item.id,
        propagatePromote,
        propagateDemote,
      );
    } else {
      await this.propagate.propagateAdminList(sel.item.id, names);
    }
    return { ok: true };
  }

  private recordAdminHistory(
    serverPath: string,
    promoted: string[],
    demoted: string[],
    isClear: boolean,
    actor: string,
  ): void {
    const historyPath = join(serverPath, 'server-history.json');
    const doc = existsSync(historyPath)
      ? (JSON.parse(readFileSync(historyPath, 'utf-8')) as Record<
          string,
          unknown
        >)
      : {};
    const arr = Array.isArray(doc.admin_history)
      ? (doc.admin_history as Record<string, unknown>[])
      : [];
    const date = panelTimestamp();

    if (isClear && promoted.length === 0) {
      arr.push({
        player: '*',
        action: 'CLEAR',
        actor: actor || 'Web',
        date,
      });
    } else {
      for (const p of promoted) {
        arr.push({
          player: p,
          action: 'PROMOTE',
          actor: actor || 'Web',
          date,
        });
      }
      for (const d of demoted) {
        arr.push({
          player: d,
          action: 'DEMOTE',
          actor: actor || 'Web',
          date,
        });
      }
    }
    doc.admin_history = arr.slice(-2000);
    writeJsonPath(historyPath, doc);
  }

  readBanList(): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    ensureBanlistFile(sel.pm.banList);
    return readJsonPath(sel.pm.banList);
  }

  uploadModSettingsDat(tmpPath: string, confirmReplace: boolean): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    if (this.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    if (!existsSync(tmpPath)) return { ok: false, error: 'tmp_not_found' };
    let size = 0;
    try {
      size = statSync(tmpPath).size;
    } catch {
      return { ok: false, error: 'tmp_not_found' };
    }
    if (size <= 0 || size > MOD_SETTINGS_MAX_BYTES)
      return { ok: false, error: 'invalid_mod_settings' };
    const raw = readFileSync(tmpPath);
    if (!isValidModSettingsBuffer(raw))
      return { ok: false, error: 'invalid_mod_settings' };
    const dst = sel.pm.modSettingsDat;
    if (existsSync(dst) && !confirmReplace)
      return { ok: false, error: 'mod_settings_exists' };
    mkdirSync(sel.pm.modsDir, { recursive: true });
    try {
      renameSync(tmpPath, dst);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    this.modSettingsSchema.invalidateInstance(sel.item.id);
    return { ok: true, name: 'mod-settings.dat', kind: 'mod_settings' };
  }

  modSettingsReadJson(): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    const p = sel.pm.modSettingsDat;
    if (!existsSync(p)) {
      const ver = gameVersion(sel.item.serverPath);
      const hasQuality = existsSync(
        join(sel.item.serverPath, 'data', 'quality'),
      );
      const doc = buildDefaultModSettingsJson(ver, hasQuality);
      return {
        ok: true,
        json_text: JSON.stringify(doc, null, 2),
        missing_file: true,
      };
    }
    try {
      const ms = ModSettings.load(readFileSync(p));
      return {
        ok: true,
        json_text: modSettingsToJsonText(ms),
        missing_file: false,
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  modSettingsWriteJson(data: unknown): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    if (this.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const p = sel.pm.modSettingsDat;
    try {
      let beforeDoc: ModSettingsJsonDoc = {};
      if (existsSync(p)) {
        try {
          const beforeMs = ModSettings.load(readFileSync(p));
          beforeDoc = JSON.parse(
            modSettingsToJsonText(beforeMs),
          ) as ModSettingsJsonDoc;
        } catch {
          // ignore parsing error for previous mod-settings
        }
      }

      const ms = modSettingsFromJson(data);
      const afterDoc = JSON.parse(
        modSettingsToJsonText(ms),
      ) as ModSettingsJsonDoc;

      const changes: { key: string; from: string; to: string }[] = [];
      const beforeData = (
        beforeDoc?.data && typeof beforeDoc.data === 'object'
          ? beforeDoc.data
          : {}
      ) as Record<string, Record<string, { value?: unknown }>>;
      const afterData = (
        afterDoc?.data && typeof afterDoc.data === 'object' ? afterDoc.data : {}
      ) as Record<string, Record<string, { value?: unknown }>>;

      for (const scope of ['startup', 'runtime-global', 'runtime-per-user']) {
        const bScope = (
          beforeData[scope] && typeof beforeData[scope] === 'object'
            ? beforeData[scope]
            : {}
        ) as Record<string, { value?: unknown }>;
        const aScope = (
          afterData[scope] && typeof afterData[scope] === 'object'
            ? afterData[scope]
            : {}
        ) as Record<string, { value?: unknown }>;
        const keys = new Set([...Object.keys(bScope), ...Object.keys(aScope)]);
        for (const key of keys) {
          const bv = bScope[key]?.value;
          const av = aScope[key]?.value;
          if (JSON.stringify(bv) === JSON.stringify(av)) continue;
          const formatVal = (v: unknown): string => {
            if (v === undefined) return '—';
            if (typeof v === 'string') return v;
            if (
              typeof v === 'number' ||
              typeof v === 'boolean' ||
              typeof v === 'bigint'
            ) {
              return String(v);
            }
            return JSON.stringify(v);
          };
          const sf = formatVal(bv);
          const st = formatVal(av);
          changes.push({ key: `[${scope}] ${key}`, from: sf, to: st });
        }
      }

      mkdirSync(sel.pm.modsDir, { recursive: true });
      writeFileSync(p, ms.save());
      this.modSettingsSchema.invalidateInstance(sel.item.id);
      return { ok: true, path: p, settings_changes: changes };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === 'expected_mod_settings_root')
        return { ok: false, error: msg };
      return { ok: false, error: msg };
    }
  }
}
