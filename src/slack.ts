import { setNotifyError } from './db'
import type { Env, Recording } from './types'

const MAX_TRANSCRIPTION = 300

function formatSize(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`
}

export function buildSlackText(recording: Recording, baseUrl: string): string {
  const link = `${baseUrl}/r/${recording.id}`

  if (recording.status === 'unparsed') {
    return `Index01 から届いたデータをパースできませんでした\n${link}`
  }

  if (recording.transcription) {
    const body =
      recording.transcription.length > MAX_TRANSCRIPTION
        ? `${recording.transcription.slice(0, MAX_TRANSCRIPTION)}...`
        : recording.transcription
    return `${body}\n${link}`
  }

  const size = recording.audio_size === null ? '' : ` (${formatSize(recording.audio_size)})`
  return `音声のみ${size}\n${link}`
}

export async function notifySlack(env: Env, recording: Recording): Promise<void> {
  if (!env.SLACK_WEBHOOK_URL) return

  try {
    const res = await fetch(env.SLACK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: buildSlackText(recording, env.PUBLIC_BASE_URL) }),
    })

    if (!res.ok) {
      await setNotifyError(env.DB, recording.id, `slack responded ${res.status}`)
    }
  } catch (error) {
    await setNotifyError(env.DB, recording.id, String(error))
  }
}
