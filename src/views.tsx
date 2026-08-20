import type { Recording } from './types'

const style = `
  body { font-family: system-ui, sans-serif; margin: 0 auto; max-width: 720px; padding: 16px; line-height: 1.6; }
  a { color: #0b62d0; }
  .item { border-bottom: 1px solid #ddd; padding: 12px 0; }
  .meta { color: #666; font-size: 0.85em; }
  pre { background: #f5f5f5; padding: 12px; overflow-x: auto; white-space: pre-wrap; word-break: break-all; }
`

function jst(unixMs: number | null): string {
  if (unixMs === null) return '不明'
  return new Date(unixMs).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })
}

function Layout({ title, children }: { title: string; children: unknown }) {
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <style>{style}</style>
      </head>
      <body>{children}</body>
    </html>
  )
}

export function IndexPage({
  recordings,
  page,
  hasNext,
}: {
  recordings: Recording[]
  page: number
  hasNext: boolean
}) {
  return (
    <Layout title="Index01 Recordings">
      <h1>Index01 Recordings</h1>
      {recordings.length === 0 && <p>まだ録音がありません。</p>}
      {recordings.map((r) => (
        <div class="item">
          <div>
            <a href={`/r/${r.id}`}>{r.transcription ? r.transcription.slice(0, 80) : '(文字起こしなし)'}</a>
          </div>
          <div class="meta">
            {jst(r.recorded_at)} / {r.client ?? '不明'}
            {r.audio_key ? ' / 音声あり' : ''}
            {r.status === 'unparsed' ? ' / パース不能' : ''}
          </div>
        </div>
      ))}
      <p>
        {page > 0 && <a href={`/?page=${page - 1}`}>前のページ</a>}{' '}
        {hasNext && <a href={`/?page=${page + 1}`}>次のページ</a>}
      </p>
    </Layout>
  )
}

export function DetailPage({ recording }: { recording: Recording }) {
  return (
    <Layout title="Recording">
      <p>
        <a href="/">一覧に戻る</a>
      </p>
      <h1>{jst(recording.recorded_at)}</h1>
      <div class="meta">
        client: {recording.client ?? '不明'} / status: {recording.status} / 受信:{' '}
        {jst(recording.created_at)}
      </div>

      {recording.audio_key && (
        <p>
          <audio controls src={`/r/${recording.id}/audio`}></audio>
        </p>
      )}

      <h2>文字起こし</h2>
      <pre>{recording.transcription ?? '(なし)'}</pre>

      {recording.notify_error && (
        <>
          <h2>通知エラー</h2>
          <pre>{recording.notify_error}</pre>
        </>
      )}

      <h2>受信ヘッダ</h2>
      <pre>{recording.raw_headers}</pre>

      <h2>受信フィールド</h2>
      <pre>{recording.raw_fields}</pre>

      {recording.raw_body_key && (
        <p>
          パースできなかった生ボディ: <code>{recording.raw_body_key}</code>{' '}
          (<a href={`/r/${recording.id}/raw`}>ダウンロード</a>)
        </p>
      )}
    </Layout>
  )
}
