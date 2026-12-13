import { Injectable } from '@nestjs/common';
import { copyFileSync, existsSync } from 'fs';
import { join } from 'path';
import { FccConfigService } from '../config/fcc-config.service';
import { InstancesService } from '../instances/instances.service';
import { readJsonFile, writeJsonFile } from '../common/json-store';
import { RuntimeService } from './runtime.service';
import { PathManager } from './path-manager';

@Injectable()
export class InstancePropagateService {
  constructor(
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly config: FccConfigService,
  ) {}

  propagateBanList(fromServerPath: string): void {
    if (!this.config.webPanel.sync_bans_across_instances) return;
    const src = join(fromServerPath, 'server-banlist.json');
    if (!existsSync(src)) return;
    for (const root of this.otherValidServerPaths(fromServerPath)) {
      try {
        copyFileSync(src, join(root, 'server-banlist.json'));
      } catch {
        /* ignore per-target errors */
      }
    }
  }

  async propagateAdminList(
    fromInstanceId: string,
    newList: string[],
  ): Promise<void> {
    if (!this.config.webPanel.sync_admins_across_instances) return;
    const cleanNew = Array.from(
      new Set(newList.map((x) => String(x || '').trim()).filter(Boolean)),
    );
    const newLowerSet = new Set(cleanNew.map((x) => x.toLowerCase()));
    for (const item of this.otherInstances(fromInstanceId)) {
      const pm = new PathManager(item.serverPath);
      const rt = this.runtime.get(item.id);
      const running = !!(rt?.proc && rt.proc.exitCode === null);
      const rawOld = existsSync(pm.adminList)
        ? readJsonFile<string[]>(pm.adminList, [])
        : [];
      const oldList = Array.isArray(rawOld)
        ? rawOld.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const oldLowerSet = new Set(oldList.map((x) => x.toLowerCase()));
      if (running) {
        for (const name of cleanNew) {
          if (!oldLowerSet.has(name.toLowerCase()))
            await this.runtime.rconExec(item.id, `/promote ${name}`);
        }
        for (const name of oldList) {
          if (!newLowerSet.has(name.toLowerCase()))
            await this.runtime.rconExec(item.id, `/demote ${name}`);
        }
      }
      writeJsonFile(pm.adminList, cleanNew);
    }
  }

  async propagateAdminDelta(
    fromInstanceId: string,
    toPromote: string[],
    toDemote: string[],
  ): Promise<void> {
    if (!this.config.webPanel.sync_admins_across_instances) return;
    const promoteClean = toPromote
      .map((x) => String(x || '').trim())
      .filter(Boolean);
    const demoteClean = toDemote
      .map((x) => String(x || '').trim())
      .filter(Boolean);
    if (!promoteClean.length && !demoteClean.length) return;
    const demoteLowerSet = new Set(demoteClean.map((x) => x.toLowerCase()));

    for (const item of this.otherInstances(fromInstanceId)) {
      const pm = new PathManager(item.serverPath);
      const rt = this.runtime.get(item.id);
      const running = !!(rt?.proc && rt.proc.exitCode === null);
      const rawOld = existsSync(pm.adminList)
        ? readJsonFile<string[]>(pm.adminList, [])
        : [];
      const oldList = Array.isArray(rawOld)
        ? rawOld.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const oldLowerSet = new Set(oldList.map((x) => x.toLowerCase()));

      const nextList = oldList.filter(
        (x) => !demoteLowerSet.has(x.toLowerCase()),
      );
      for (const name of promoteClean) {
        if (!nextList.some((x) => x.toLowerCase() === name.toLowerCase())) {
          nextList.push(name);
        }
      }

      if (running) {
        for (const name of promoteClean) {
          if (!oldLowerSet.has(name.toLowerCase()))
            await this.runtime.rconExec(item.id, `/promote ${name}`);
        }
        for (const name of demoteClean) {
          if (oldLowerSet.has(name.toLowerCase()))
            await this.runtime.rconExec(item.id, `/demote ${name}`);
        }
      }
      writeJsonFile(pm.adminList, nextList);
    }
  }

  propagateWhitelist(fromServerPath: string): void {
    if (!this.config.webPanel.sync_whitelist_across_instances) return;
    const src = join(fromServerPath, 'server-whitelist.json');
    const data = existsSync(src) ? readJsonFile<unknown[]>(src, []) : [];
    for (const root of this.otherValidServerPaths(fromServerPath)) {
      try {
        writeJsonFile(join(root, 'server-whitelist.json'), data);
      } catch {
        /* ignore */
      }
    }
  }

  private otherInstances(fromId: string) {
    return this.instances
      .load()
      .items.filter(
        (it) => it.id !== fromId && this.isValidServerPath(it.serverPath),
      );
  }

  private otherValidServerPaths(fromServerPath: string): string[] {
    const norm = String(fromServerPath || '').trim();
    return this.instances
      .load()
      .items.filter(
        (it) => it.serverPath !== norm && this.isValidServerPath(it.serverPath),
      )
      .map((it) => it.serverPath);
  }

  private isValidServerPath(serverPath: string): boolean {
    return existsSync(join(serverPath, 'data', 'base', 'info.json'));
  }
}
