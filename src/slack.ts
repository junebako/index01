import { setNotifyError } from './db'
import type { Env, Recording } from './types'

const MAX_TRANSCRIPTION = 300

function formatSize(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`
}

export function buildSlackText(recording: Recording): string {
  if (recording.status === 'unparsed') {
    return `Index01 から届いたデータをパースできませんでした`
  }

  if (recording.transcription) {
    return recording.transcription.length > MAX_TRANSCRIPTION
      ? `${recording.transcription.slice(0, MAX_TRANSCRIPTION)}...`
      : recording.transcription
  }

  const size = recording.audio_size === null ? '' : ` (${formatSize(recording.audio_size)})`
  return `音声のみ${size}`
}

// 例外メッセージに (fetch がリクエスト URL を埋め込むなどして) Slack Webhook URL 自体が
// 含まれてしまうことがある。それをそのまま notify_error に保存すると、シークレットである
// Webhook URL が D1 経由で詳細ページに表示されてしまうため、保存前に伏せ字にする。
function redactWebhookUrl(message: string, webhookUrl: string | undefined): string {
  if (!webhookUrl) return message
  return message.split(webhookUrl).join('[redacted]')
}

export async function notifySlack(env: Env, recording: Recording): Promise<void> {
  if (!env.SLACK_WEBHOOK_URL) return

  try {
    const res = await fetch(env.SLACK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: buildSlackText(recording) }),
    })

    if (!res.ok) {
      await setNotifyError(env.DB, recording.id, `slack responded ${res.status}`)
    }
  } catch (error) {
    await setNotifyError(env.DB, recording.id, redactWebhookUrl(String(error), env.SLACK_WEBHOOK_URL))
  }
}
