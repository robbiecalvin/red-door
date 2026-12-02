import type { Pool } from "pg";

import type { ChatMessage, ChatPersistenceChange, ChatPersistenceState } from "../services/chatService";

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

function parseMedia(value: unknown): ChatMessage["media"] {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const kind = raw.kind;
  if (kind !== "image" && kind !== "video" && kind !== "audio") return undefined;
  const objectKey = asString(raw.objectKey);
  const mimeType = asString(raw.mimeType);
  const durationRaw = raw.durationSeconds;
  const durationSeconds = typeof durationRaw === "number" && Number.isFinite(durationRaw) ? durationRaw : undefined;
  if (!objectKey || !mimeType) return undefined;
  return { kind, objectKey, mimeType, durationSeconds };
}

function parseMessage(row: Record<string, unknown>): ChatMessage | null {
  const messageId = asString(row.message_id);
  const threadId = asString(row.thread_id);
  const chatKind = row.chat_kind;
  const fromKey = asString(row.from_key);
  const toKey = asString(row.to_key);
  const text = asString(row.text);
  const createdAtMs = asNumber(row.created_at_ms);
  const deliveredAtRaw = row.delivered_at_ms;
  const readAtRaw = row.read_at_ms;
  const expiresAtRaw = row.expires_at_ms;

  const media = parseMedia(row.media_json);
  if (!messageId || !threadId || !fromKey || !toKey || (!text && !media) || !Number.isFinite(createdAtMs)) return null;
  if (chatKind !== "cruise" && chatKind !== "date") return null;

  const deliveredAtMs = deliveredAtRaw === null || deliveredAtRaw === undefined ? undefined : asNumber(deliveredAtRaw);
  const readAtMs = readAtRaw === null || readAtRaw === undefined ? undefined : asNumber(readAtRaw);
  const expiresAtMs = expiresAtRaw === null || expiresAtRaw === undefined ? undefined : asNumber(expiresAtRaw);

  return {
    messageId,
    chatId: threadId,
    chatKind,
    fromKey,
    toKey,
    text,
    media,
    createdAtMs,
    deliveredAtMs: Number.isFinite(deliveredAtMs) ? deliveredAtMs : undefined,
    readAtMs: Number.isFinite(readAtMs) ? readAtMs : undefined,
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : undefined
  };
}

export type ChatStateRepository = Readonly<{
  loadState(): Promise<ChatPersistenceState>;
  saveChange(change: ChatPersistenceChange): Promise<void>;
}>;

export function createPostgresChatStateRepository(pool: Pool): ChatStateRepository {
  // The server serializes calls. Keep failed changes for the next flush.
  const messages = new Map<string, ChatMessage | null>();
  const cursors = new Map<string, number | null>();
  const permanentSqlStates = new Set(["22001", "22003", "22007", "22P02", "23502", "23505", "23514"]);
  const isPermanentRecordError = (error: unknown): boolean => {
    const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
    return typeof code === "string" && permanentSqlStates.has(code);
  };
  return {
    async loadState(): Promise<ChatPersistenceState> {
      const [messagesRes, cursorsRes] = await Promise.all([
        pool.query(
          `SELECT message_id, thread_id, chat_kind, from_key, to_key, text, media_json,
                  created_at_ms, delivered_at_ms, read_at_ms, expires_at_ms
           FROM chat_messages`
        ),
        pool.query("SELECT thread_user_key, read_at_ms, receipt_at_ms FROM chat_read_cursors")
      ]);

      const grouped = new Map<string, ChatMessage[]>();
      for (const row of messagesRes.rows) {
        const msg = parseMessage(row as Record<string, unknown>);
        if (!msg) continue;
        const list = grouped.get(msg.chatId) ?? [];
        list.push(msg);
        grouped.set(msg.chatId, list);
      }

      const threads = Array.from(grouped.entries()).map(([threadId, messages]) => ({
        threadId,
        messages: messages.sort((a, b) => a.createdAtMs - b.createdAtMs)
      }));

      const readCursors = cursorsRes.rows
        .map((row) => {
          const key = asString((row as Record<string, unknown>).thread_user_key);
          const readAtMs = asNumber((row as Record<string, unknown>).read_at_ms);
          if (!key || !Number.isFinite(readAtMs)) return null;
          const receiptAtMs = asNumber((row as Record<string, unknown>).receipt_at_ms);
          return { threadUserKey: key, readAtMs, ...(Number.isFinite(receiptAtMs) ? { receiptAtMs } : {}) };
        })
        .filter((v): v is { threadUserKey: string; readAtMs: number } => v !== null);

      return { threads, readCursors };
    },

    async saveChange(change: ChatPersistenceChange): Promise<void> {
      for (const msg of change.messages ?? []) messages.set(msg.messageId, msg);
      for (const id of change.deletedMessageIds ?? []) messages.set(id, null);
      if (change.cursor) cursors.set(change.cursor.threadUserKey, change.cursor.readAtMs);
      for (const key of change.deletedCursorKeys ?? []) cursors.set(key, null);
      if (!messages.size && !cursors.size) return;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        let permanentError: unknown;
        let savepoint = 0;
        for (const [id, msg] of messages) {
          const point = `chat_message_${savepoint++}`;
          await client.query(`SAVEPOINT ${point}`);
          try {
            if (!msg) {
              await client.query("DELETE FROM chat_messages WHERE message_id = $1", [id]);
            } else {
              await client.query(
                `INSERT INTO chat_messages (
                  message_id, thread_id, chat_kind, from_key, to_key, text, media_json,
                  created_at_ms, delivered_at_ms, read_at_ms, expires_at_ms
                ) VALUES (
                  $1, $2, $3, $4, $5, $6, $7::jsonb,
                  $8, $9, $10, $11
                ) ON CONFLICT (message_id) DO NOTHING`,
                [
                  msg.messageId,
                  msg.chatId,
                  msg.chatKind,
                  msg.fromKey,
                  msg.toKey,
                  msg.text,
                  msg.media ? JSON.stringify(msg.media) : null,
                  msg.createdAtMs,
                  msg.deliveredAtMs ?? null,
                  msg.readAtMs ?? null,
                  msg.expiresAtMs ?? null
                ]
              );
            }
            await client.query(`RELEASE SAVEPOINT ${point}`);
          } catch (error) {
            if (!isPermanentRecordError(error)) throw error;
            await client.query(`ROLLBACK TO SAVEPOINT ${point}`);
            await client.query(`RELEASE SAVEPOINT ${point}`);
            messages.delete(id);
            permanentError ??= error;
          }
        }
        for (const [key, readAtMs] of cursors) {
          const point = `chat_cursor_${savepoint++}`;
          await client.query(`SAVEPOINT ${point}`);
          try {
            if (readAtMs === null) {
              await client.query("DELETE FROM chat_read_cursors WHERE thread_user_key = $1", [key]);
            } else {
              await client.query(
                `INSERT INTO chat_read_cursors (thread_user_key, read_at_ms, receipt_at_ms) VALUES ($1, $2, $3)
                 ON CONFLICT (thread_user_key) DO UPDATE
                 SET read_at_ms = GREATEST(chat_read_cursors.read_at_ms, EXCLUDED.read_at_ms),
                     receipt_at_ms = CASE WHEN EXCLUDED.read_at_ms > chat_read_cursors.read_at_ms
                                          THEN EXCLUDED.receipt_at_ms ELSE chat_read_cursors.receipt_at_ms END`,
                [key, readAtMs, change.cursor?.receiptAtMs ?? null]
              );
            }
            await client.query(`RELEASE SAVEPOINT ${point}`);
          } catch (error) {
            if (!isPermanentRecordError(error)) throw error;
            await client.query(`ROLLBACK TO SAVEPOINT ${point}`);
            await client.query(`RELEASE SAVEPOINT ${point}`);
            cursors.delete(key);
            permanentError ??= error;
          }
        }
        await client.query("COMMIT");
        messages.clear();
        cursors.clear();
        if (permanentError) throw permanentError;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          // Preserve the write failure as the primary diagnostic. Attach the
          // rollback failure for logging/inspection without masking the cause.
          if (error && typeof error === "object") {
            (error as { rollbackError?: unknown }).rollbackError = rollbackError;
          }
        }
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
