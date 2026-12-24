import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'voice-summary',
  component: 'Pane',
  requestId: 'voice-summary-key',
  props: {
    title: 'ElevenLabs API key',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 7 },
    view: {},
  },
} as const

// A made-up value in no real key's format.
const TYPED = 'test-value-123'

test('a pasted key goes to .env.local and nowhere else', async ($, on) => {
  const session = mock.session(on)
  mock.store(on)
  const files = new Map<string, string>([['/data/.env.local', 'OTHER=1\n']])
  const sent: string[] = []
  const toasts: string[] = []
  const logs: string[] = []
  let closed = 0
  let played = 0

  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('ENOENT')

    return { value: text }
  })
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)

    return { value: undefined }
  })
  on('ui.close', () => {
    closed++

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    logs.push(e.text)

    return { value: undefined }
  })
  on('http.fetch', (_, e) => {
    sent.push(String(e.init?.headers?.['xi-api-key']))

    return {
      value: {
        status: 200,
        ok: true,
        headers: {},
        text: JSON.stringify({ audio_base64: 'AAAA' }),
      },
    }
  })
  on('audio.play', () => {
    played++

    return { value: undefined }
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    files.set('/data/.env.local', 'OTHER=1\n')
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.input({ key: 'key', text: `  ELEVENLABS_API_KEY="${TYPED}" ` })

    expect(files.get('/data/.env.local')).toBe(
      `OTHER=1\nELEVENLABS_API_KEY=${TYPED}\n`,
    )
    // The saved key is the one ElevenLabs is then called with.
    expect(sent.at(-1)).toBe(TYPED)
    await ui.unmount()
  }

  expect(closed).toBe(2)
  expect(played).toBe(2)
  // Nothing of the key reaches the conversation, a toast or a log line.
  expect(JSON.stringify(session)).not.toContain(TYPED)
  expect(toasts.join('\n')).not.toContain(TYPED)
  expect(logs.join('\n')).not.toContain(TYPED)
})

test('an empty submit saves nothing', async ($, on) => {
  let writes = 0
  on('fs.write', () => {
    writes++

    return { value: undefined }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'key', text: '   ' })

  expect(writes).toBe(0)
  await ui.unmount()
})
