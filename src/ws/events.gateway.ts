import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { SessionService } from '../auth/session.service';
import { UsersService } from '../auth/users.service';
import type { SessionUser } from '../common/types';

/** Room name for a specific instance's status updates. */
function instanceRoom(instanceId: string): string {
  return `instance:${instanceId}`;
}

/** Sub-room for live console log lines (`control` tab required). */
function instanceLogsRoom(instanceId: string): string {
  return `instance:${instanceId}:logs`;
}

/** Sub-room for live chat and online player updates (`control` or `players` tab required). */
function instancePlayersRoom(instanceId: string): string {
  return `instance:${instanceId}:players`;
}

@Injectable()
@WebSocketGateway({
  cors: { origin: '*' },
  // Path is the default `/socket.io`
})
export class EventsGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly log = new Logger(EventsGateway.name);

  @WebSocketServer()
  server!: Server;

  /** Maps socket.id → authenticated username */
  private readonly authenticated = new Map<string, string>();

  /** Maps socket.id → set of allowed instance IDs (or '*' for admins) */
  private readonly allowedInstances = new Map<string, Set<string>>();

  /** Maps socket.id → session token (re-validated on subscribe and periodically) */
  private readonly tokens = new Map<string, string>();

  /** Maps socket.id → tabs of the user (live data needs control or players) */
  private readonly socketTabs = new Map<string, string[]>();

  /** Maps socket.id → whether the user is an administrator */
  private readonly socketIsAdmin = new Map<string, boolean>();

  private readonly unsubscribeRevoked?: () => void;
  private readonly revalidateTimer?: NodeJS.Timeout;

  constructor(
    private readonly sessions: SessionService,
    private readonly users: UsersService,
  ) {
    this.unsubscribeRevoked = this.sessions.onTokenRevoked?.((token) =>
      this.disconnectToken(token),
    );
    this.revalidateTimer = setInterval(() => void this.revalidateAll(), 60_000);
    this.revalidateTimer.unref();
  }

  onModuleDestroy(): void {
    this.unsubscribeRevoked?.();
    if (this.revalidateTimer) clearInterval(this.revalidateTimer);
  }

  // ── Connection lifecycle ─────────────────────────────────────────────

  async handleConnection(client: Socket): Promise<void> {
    const rawToken = (client.handshake?.auth as Record<string, unknown>)?.token;
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';

    if (!token) {
      client.disconnect(true);
      return;
    }

    const user = await this.sessions.resolve(token);
    if (!user || !user.enabled) {
      client.disconnect(true);
      return;
    }

    this.authenticated.set(client.id, user.username);
    this.tokens.set(client.id, token);
    this.applyUser(client.id, user);

    this.log.debug(`WS connected: ${user.username} (${client.id})`);
  }

  handleDisconnect(client: Socket): void {
    const username = this.authenticated.get(client.id);
    this.authenticated.delete(client.id);
    this.allowedInstances.delete(client.id);
    this.tokens.delete(client.id);
    this.socketTabs.delete(client.id);
    this.socketIsAdmin.delete(client.id);
    if (username) {
      this.log.debug(`WS disconnected: ${username} (${client.id})`);
    }
  }

  // ── Client subscriptions ─────────────────────────────────────────────

  @SubscribeMessage('subscribe_instance')
  async handleSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { instanceId?: string },
  ): Promise<void> {
    const instanceId = String(data?.instanceId || '').trim();
    if (!instanceId) return;

    // Re-check the session so revoked, disabled or re-scoped users lose access
    if (!(await this.refreshClient(client))) return;

    if (!this.canAccessInstance(client.id, instanceId)) {
      return;
    }

    const desiredRooms = new Set<string>([instanceRoom(instanceId)]);
    if (this.hasLogsTab(client.id)) {
      desiredRooms.add(instanceLogsRoom(instanceId));
    }
    if (this.hasPlayersTab(client.id)) {
      desiredRooms.add(instancePlayersRoom(instanceId));
    }

    // Leave any other instance rooms first (one instance at a time)
    for (const room of client.rooms) {
      if (room.startsWith('instance:') && !desiredRooms.has(room)) {
        void client.leave(room);
      }
    }

    for (const room of desiredRooms) {
      void client.join(room);
    }
  }

  @SubscribeMessage('unsubscribe_instance')
  handleUnsubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { instanceId?: string },
  ): void {
    const instanceId = String(data?.instanceId || '').trim();
    if (!instanceId) return;
    void client.leave(instanceRoom(instanceId));
    void client.leave(instanceLogsRoom(instanceId));
    void client.leave(instancePlayersRoom(instanceId));
  }

  // ── Server-side emit methods (called by other services) ──────────────

  /** Push a single log line to subscribed clients that hold the `control` tab. */
  emitLogLine(instanceId: string, line: string): void {
    if (!this.server) return;
    this.server.to(instanceLogsRoom(instanceId)).emit('log_line', {
      instanceId,
      line,
    });
  }

  /** Push a status update to all clients subscribed to this instance. */
  emitStatusUpdate(instanceId: string, status: Record<string, unknown>): void {
    if (!this.server) return;
    this.server.to(instanceRoom(instanceId)).emit('status_update', {
      instanceId,
      ...status,
    });
    this.notifyInstancesChanged(instanceId);
  }

  /** Push a chat line to subscribed clients that hold `control` or `players`. */
  emitChatLine(instanceId: string, line: string): void {
    if (!this.server) return;
    this.server.to(instancePlayersRoom(instanceId)).emit('chat_line', {
      instanceId,
      line,
    });
  }

  /** Push players update to subscribed clients that hold `control` or `players`. */
  emitPlayersUpdate(
    instanceId: string,
    onlinePlayers: Record<string, string>,
  ): void {
    if (!this.server) return;
    this.server.to(instancePlayersRoom(instanceId)).emit('players_update', {
      instanceId,
      online_players: Object.entries(onlinePlayers).map(([name, since]) => ({
        name,
        since,
      })),
    });
    this.notifyInstancesChanged(instanceId);
  }

  /** Notify authenticated clients with access to `instanceId` to refresh the instances list. */
  notifyInstancesChanged(instanceId?: string): void {
    if (!this.server) return;
    const iid = String(instanceId || '').trim();
    for (const [socketId] of this.authenticated) {
      if (iid && !this.canAccessInstance(socketId, iid)) continue;
      const socket = this.server.sockets.sockets.get(socketId);
      if (!socket) continue;
      socket.emit('instances_update', iid ? { instanceId: iid } : {});
    }
  }

  /** Broadcast instances list update to all authenticated clients. */
  broadcastInstancesList(data: Record<string, unknown>): void {
    if (!this.server) return;
    for (const [socketId] of this.authenticated) {
      const socket = this.server.sockets.sockets.get(socketId);
      if (!socket) continue;
      socket.emit(
        'instances_update',
        this.filterInstancesPayload(socketId, data),
      );
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private applyUser(socketId: string, user: SessionUser): void {
    this.allowedInstances.set(
      socketId,
      new Set<string>(
        Array.isArray(user.instance_ids) ? user.instance_ids : [],
      ),
    );
    this.socketTabs.set(socketId, Array.isArray(user.tabs) ? user.tabs : []);
    this.socketIsAdmin.set(socketId, user.role === 'administrator');
  }

  private hasLogsTab(socketId: string): boolean {
    const tabs = this.socketTabs.get(socketId) ?? [];
    return tabs.includes('control');
  }

  private hasPlayersTab(socketId: string): boolean {
    const tabs = this.socketTabs.get(socketId) ?? [];
    return tabs.includes('control') || tabs.includes('players');
  }

  /** Re-resolves the socket's session; disconnects and returns false when it is gone. */
  private async refreshClient(client: Socket): Promise<boolean> {
    const token = this.tokens.get(client.id);
    const user = token ? await this.sessions.resolve(token) : null;
    if (!user || !user.enabled) {
      client.disconnect(true);
      return false;
    }
    this.applyUser(client.id, user);
    this.dropForbiddenRooms(client);
    return true;
  }

  private dropForbiddenRooms(client: Socket): void {
    for (const room of client.rooms) {
      if (!room.startsWith('instance:')) continue;
      const rest = room.slice('instance:'.length);
      const colonIdx = rest.indexOf(':');
      const id = colonIdx === -1 ? rest : rest.slice(0, colonIdx);
      const channel = colonIdx === -1 ? 'status' : rest.slice(colonIdx + 1);
      const allowed =
        this.canAccessInstance(client.id, id) &&
        (channel === 'status' ||
          (channel === 'logs' && this.hasLogsTab(client.id)) ||
          (channel === 'players' && this.hasPlayersTab(client.id)));
      if (!allowed) {
        void client.leave(room);
      }
    }
  }

  private disconnectToken(token: string): void {
    for (const [socketId, t] of this.tokens) {
      if (t === token)
        this.server?.sockets?.sockets?.get(socketId)?.disconnect(true);
    }
  }

  private async revalidateAll(): Promise<void> {
    if (!this.server?.sockets?.sockets) return;
    for (const socketId of [...this.tokens.keys()]) {
      const client = this.server.sockets.sockets.get(socketId);
      if (client) await this.refreshClient(client);
    }
  }

  private filterInstancesPayload(
    socketId: string,
    data: Record<string, unknown>,
  ): Record<string, unknown> {
    const allowed = this.allowedInstances.get(socketId);
    const isAdmin = this.socketIsAdmin.get(socketId) === true;
    if (!Array.isArray(data.items)) return data;
    let items = data.items as Record<string, unknown>[];
    if (allowed && !allowed.has('*')) {
      items = items.filter(
        (it) => typeof it?.id === 'string' && allowed.has(it.id),
      );
    }
    if (!isAdmin) {
      items = items.map((it) => {
        if (!it || typeof it !== 'object' || !('rconPassword' in it)) return it;
        const redacted = { ...it };
        delete redacted.rconPassword;
        return redacted;
      });
    }
    return items === data.items ? data : { ...data, items };
  }

  private canAccessInstance(socketId: string, instanceId: string): boolean {
    const allowed = this.allowedInstances.get(socketId);
    if (!allowed) return false;
    if (allowed.has('*')) return true;
    return allowed.has(instanceId);
  }
}
