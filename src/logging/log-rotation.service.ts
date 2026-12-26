import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { FccConfigService } from '../config/fcc-config.service';
import { PathsService } from '../config/paths.service';
import { safeStr } from '../common/trim.util';

const DEFAULT_MAX_MB = 50;
const DEFAULT_INTERVAL_HOURS = 24;
const DEFAULT_BACKUP_COUNT = 3;
const SERVICE_LOG_PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Matches NSSM timestamp-rotated service log archives (e.g. service.stdout.20261227T001500.123.log). */
const NSSM_ROTATED_LOG_RE =
  /^(service\.stdout|service\.stderr|caddy\.err|caddy)\.\d{8}T\d{6}(?:\.\d+)?\.log$/i;

@Injectable()
export class LogRotationService implements OnModuleInit, OnModuleDestroy {
  private maxBytes = DEFAULT_MAX_MB * 1024 * 1024;
  private intervalSec = DEFAULT_INTERVAL_HOURS * 3600;
  private backupCount = DEFAULT_BACKUP_COUNT;
  private logWriteInstance = true;
  private logWriteWeb = false;
  private logWriteMaintenance = false;
  private logWriteAudit = false;
  private lastCheckMonotonic = new Map<string, number>();
  private servicePruneTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: FccConfigService,
    @Optional() private readonly paths?: PathsService,
  ) {}

  onModuleInit(): void {
    this.syncFromConfig();
    if (this.paths?.logsDir) {
      this.pruneRotatedServiceLogs();
      this.servicePruneTimer = setInterval(() => {
        this.pruneRotatedServiceLogs();
      }, SERVICE_LOG_PRUNE_INTERVAL_MS);
      this.servicePruneTimer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.servicePruneTimer) {
      clearInterval(this.servicePruneTimer);
      this.servicePruneTimer = null;
    }
  }

  syncFromConfig(): void {
    const wp = this.config.webPanel;
    const mb = clampInt(wp.log_rotation_max_mb, 1, 2048, DEFAULT_MAX_MB);
    const hours = clampInt(
      wp.log_rotation_interval_hours,
      1,
      8760,
      DEFAULT_INTERVAL_HOURS,
    );
    const backups = clampInt(
      wp.log_rotation_backup_count,
      1,
      20,
      DEFAULT_BACKUP_COUNT,
    );

    const newMax = mb * 1024 * 1024;
    const newInterval = hours * 3600;
    const inst = wp.log_write_instance;
    const web = wp.log_write_web;
    const maint = wp.log_write_maintenance;
    const audit = wp.log_write_audit;

    const changed =
      newMax !== this.maxBytes ||
      newInterval !== this.intervalSec ||
      backups !== this.backupCount ||
      inst !== this.logWriteInstance ||
      web !== this.logWriteWeb ||
      maint !== this.logWriteMaintenance ||
      audit !== this.logWriteAudit;

    this.maxBytes = newMax;
    this.intervalSec = newInterval;
    this.backupCount = backups;
    this.logWriteInstance = inst;
    this.logWriteWeb = web;
    this.logWriteMaintenance = maint;
    this.logWriteAudit = audit;

    if (changed) this.lastCheckMonotonic.clear();
  }

  logWriteInstanceEnabled(): boolean {
    return this.config.webPanel.log_write_instance;
  }

  logWriteWebEnabled(): boolean {
    return this.config.webPanel.log_write_web;
  }

  logWriteMaintenanceEnabled(): boolean {
    return this.config.webPanel.log_write_maintenance;
  }

  logWriteAuditEnabled(): boolean {
    return this.config.webPanel.log_write_audit;
  }

  /** Append one line; size is checked for rotation at most once per interval per file. */
  appendLine(path: string, line: string): void {
    const msg = String(line ?? '').replace(/\r?\n$/, '');
    const p = String(path || '').trim();
    if (!p) return;

    try {
      mkdirSync(dirname(p), { recursive: true });
    } catch {
      return;
    }

    let key: string;
    try {
      key = resolve(p);
    } catch {
      key = p;
    }

    const now = performance.now();
    const last = this.lastCheckMonotonic.get(key);
    if (last === undefined || now - last >= this.intervalSec * 1000) {
      this.lastCheckMonotonic.set(key, now);
      if (existsSync(p)) {
        try {
          if (statSync(p).size >= this.maxBytes) {
            this.rotateNumberedBackups(p, this.backupCount);
          }
        } catch {
          /* ignore stat errors */
        }
      }
    }

    try {
      appendFileSync(p, msg + '\n', 'utf-8');
    } catch {
      /* ignore append errors */
    }
  }

  private rotateNumberedBackups(path: string, backupCount: number): void {
    if (backupCount < 1) return;
    const dir = dirname(path);
    const base = basename(path);

    const lastPath = join(dir, `${base}.${backupCount}`);
    if (existsSync(lastPath)) {
      try {
        unlinkSync(lastPath);
      } catch {
        /* ignore */
      }
    }

    for (let i = backupCount - 1; i >= 1; i--) {
      const src = join(dir, `${base}.${i}`);
      const dst = join(dir, `${base}.${i + 1}`);
      if (existsSync(src)) {
        try {
          renameSync(src, dst);
        } catch {
          /* ignore */
        }
      }
    }

    const one = join(dir, `${base}.1`);
    if (existsSync(path)) {
      try {
        renameSync(path, one);
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Prunes timestamped NSSM rotated service logs (service.stdout/stderr, caddy/caddy.err)
   * beyond the configured backup count, since NSSM does not enforce an archive count cap.
   */
  pruneRotatedServiceLogs(logsDir?: string, maxKeep?: number): number {
    const dir = (logsDir ?? this.paths?.logsDir ?? '').trim();
    if (!dir || !existsSync(dir)) return 0;

    const keep = clampInt(
      maxKeep ?? this.backupCount,
      1,
      20,
      DEFAULT_BACKUP_COUNT,
    );

    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return 0;
    }

    const grouped = new Map<string, string[]>();
    for (const name of entries) {
      const m = NSSM_ROTATED_LOG_RE.exec(name);
      if (!m) continue;
      const prefix = m[1].toLowerCase();
      const list = grouped.get(prefix) ?? [];
      list.push(name);
      grouped.set(prefix, list);
    }

    let removed = 0;
    for (const files of grouped.values()) {
      if (files.length <= keep) continue;
      files.sort((a, b) => b.localeCompare(a));
      for (const stale of files.slice(keep)) {
        try {
          unlinkSync(join(dir, stale));
          removed += 1;
        } catch {
          /* ignore busy or locked log files */
        }
      }
    }

    return removed;
  }
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = typeof value === 'number' ? value : parseInt(safeStr(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
