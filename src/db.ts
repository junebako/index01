import type { Recording } from './types'

export async function insertRecording(db: D1Database, recording: Recording): Promise<void> {
  await db
    .prepare(
      `INSERT INTO recordings (
        id, recorded_at, client, transcription,
        audio_key, audio_size, audio_content_type,
        status, raw_headers, raw_fields, raw_body_key, notify_error, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      recording.id,
      recording.recorded_at,
      recording.client,
      recording.transcription,
      recording.audio_key,
      recording.audio_size,
      recording.audio_content_type,
      recording.status,
      recording.raw_headers,
      recording.raw_fields,
      recording.raw_body_key,
      recording.notify_error,
      recording.created_at,
    )
    .run()
}

export async function listRecordings(db: D1Database, limit: number, offset: number): Promise<Recording[]> {
  const { results } = await db
    .prepare('SELECT * FROM recordings ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .bind(limit, offset)
    .all<Recording>()

  return results
}

// 音声のみの録音や unparsed の録音は文字起こしを持たないので、メモとしては返さない
const HAS_TRANSCRIPTION = "transcription IS NOT NULL AND transcription != ''"

export async function listLatestTranscriptions(db: D1Database, limit: number): Promise<Recording[]> {
  const { results } = await db
    .prepare(`SELECT * FROM recordings WHERE ${HAS_TRANSCRIPTION} ORDER BY created_at DESC LIMIT ?`)
    .bind(limit)
    .all<Recording>()

  return results
}

// [since, until) に録音されたものを古い順に返す。どちらも省略でき、省略した側は無制限。
// 録音日時がない場合は受信日時で代用する。
export async function listTranscriptionsBetween(
  db: D1Database,
  since: number | undefined,
  until: number | undefined,
): Promise<Recording[]> {
  const conditions = [HAS_TRANSCRIPTION]
  const params: number[] = []
  if (since !== undefined) {
    conditions.push('COALESCE(recorded_at, created_at) >= ?')
    params.push(since)
  }
  if (until !== undefined) {
    conditions.push('COALESCE(recorded_at, created_at) < ?')
    params.push(until)
  }

  const { results } = await db
    .prepare(
      `SELECT * FROM recordings WHERE ${conditions.join(' AND ')} ORDER BY COALESCE(recorded_at, created_at) ASC`,
    )
    .bind(...params)
    .all<Recording>()

  return results
}

export async function getRecording(db: D1Database, id: string): Promise<Recording | null> {
  return await db.prepare('SELECT * FROM recordings WHERE id = ?').bind(id).first<Recording>()
}

export async function setNotifyError(db: D1Database, id: string, message: string): Promise<void> {
  await db.prepare('UPDATE recordings SET notify_error = ? WHERE id = ?').bind(message, id).run()
}
