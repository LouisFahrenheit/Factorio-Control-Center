import { closeSync, openSync, readSync, statSync } from 'fs';

export const TELEGRAM_VOLUME_MAX_BYTES = 48 * 1024 * 1024;
const TELEGRAM_UPLOAD_TIMEOUT_MS = 180_000;

export interface TelegramUploadOptions {
  botToken: string;
  chatId: string;
  topicId?: number | null;
  localPath: string;
  fileName: string;
  caption: string;
}

interface TelegramApiResponse {
  ok?: boolean;
  description?: string;
  result?: {
    message_id?: number;
  };
}

export class TelegramStorageProvider {
  constructor(
    private readonly apiBaseUrl = 'https://api.telegram.org',
    private readonly volumeMaxBytes = TELEGRAM_VOLUME_MAX_BYTES,
  ) {}

  async testConnection(
    botToken: string,
    chatId: string,
    topicId?: number | null,
  ): Promise<void> {
    const token = botToken.trim();
    const chat = chatId.trim();
    if (!token || !chat) {
      throw new Error('cloud_storage_invalid_config');
    }

    const meRes = await fetch(`${this.apiBaseUrl}/bot${token}/getMe`, {
      signal: AbortSignal.timeout(15_000),
    });
    const meJson = (await meRes
      .json()
      .catch(() => ({}))) as TelegramApiResponse;
    if (!meRes.ok || !meJson.ok) {
      throw new Error('cloud_storage_auth_failed');
    }

    const chatRes = await fetch(`${this.apiBaseUrl}/bot${token}/getChat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat }),
      signal: AbortSignal.timeout(15_000),
    });
    const chatJson = (await chatRes
      .json()
      .catch(() => ({}))) as TelegramApiResponse;
    if (!chatRes.ok || !chatJson.ok) {
      throw new Error(chatJson.description || 'telegram_chat_unreachable');
    }

    if (topicId !== null && topicId !== undefined && topicId <= 0) {
      throw new Error('cloud_storage_invalid_config');
    }
  }

  async uploadFile(
    opts: TelegramUploadOptions,
  ): Promise<{ messageIds: number[]; volumes: number }> {
    const token = opts.botToken.trim();
    const chatId = opts.chatId.trim();
    if (!token || !chatId) {
      throw new Error('cloud_storage_invalid_config');
    }

    const totalSize = statSync(opts.localPath).size;
    const maxChunk = Math.max(1024, this.volumeMaxBytes);
    const totalParts = Math.max(1, Math.ceil(totalSize / maxChunk));
    const messageIds: number[] = [];

    let fd: number | null = null;
    try {
      fd = openSync(opts.localPath, 'r');
      for (let partIdx = 0; partIdx < totalParts; partIdx += 1) {
        const offset = partIdx * maxChunk;
        const partLen = Math.min(maxChunk, Math.max(0, totalSize - offset));
        const buf = Buffer.alloc(partLen);
        if (partLen > 0) {
          readSync(fd, buf, 0, partLen, offset);
        }

        const partNum = String(partIdx + 1).padStart(3, '0');
        const partFileName =
          totalParts > 1 ? `${opts.fileName}.${partNum}` : opts.fileName;
        const partCaption =
          totalParts > 1
            ? `${opts.caption} [${partIdx + 1}/${totalParts}]`
            : opts.caption;

        const form = new FormData();
        form.append('chat_id', chatId);
        if (opts.topicId && opts.topicId > 0) {
          form.append('message_thread_id', String(opts.topicId));
        }
        if (partCaption) {
          form.append('caption', partCaption.slice(0, 1024));
        }
        const blob = new Blob([new Uint8Array(buf)], {
          type: 'application/octet-stream',
        });
        form.append('document', blob, partFileName);

        const res = await fetch(`${this.apiBaseUrl}/bot${token}/sendDocument`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(TELEGRAM_UPLOAD_TIMEOUT_MS),
        });
        const data = (await res
          .json()
          .catch(() => ({}))) as TelegramApiResponse;
        if (!res.ok || !data.ok) {
          throw new Error(data.description || `telegram_http_${res.status}`);
        }
        if (typeof data.result?.message_id === 'number') {
          messageIds.push(data.result.message_id);
        }
      }
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }

    return { messageIds, volumes: totalParts };
  }
}
