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

test('a voice ID typed beside the key is stored with it', async ($, on) => {
  const store = mock.store(on)
  const files = new Map<string, string>()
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
  on('ui.close', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  const urls: string[] = []
  on('http.fetch', (_, e) => {
    urls.push(e.url)

    return {
      value: {
        status: 200,
        ok: true,
        headers: {},
        text: JSON.stringify({ audio_base64: 'AAAA' }),
      },
    }
  })
  on('audio.play', () => ({ value: undefined }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'voice', text: 'Voice123', kind: 'change' })
  await ui.input({ key: 'key', text: TYPED, kind: 'change' })
  await ui.press({ key: 'save' })

  expect(files.get('/data/.env.local')).toBe(`ELEVENLABS_API_KEY=${TYPED}\n`)
  expect(urls.at(-1)).toContain('/text-to-speech/Voice123/')
  expect(JSON.stringify(store)).not.toContain(TYPED)
  await ui.unmount()
})

test('a model ElevenLabs refuses is spoken with flash', async ($, on) => {
  mock.store(on)
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('fs.read', () => ({ value: `ELEVENLABS_API_KEY=${TYPED}\n` }))
  on('ui.close', () => ({ value: undefined }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  const models: string[] = []
  on('http.fetch', (_, e) => {
    const model = String(JSON.parse(String(e.init?.body)).model_id)
    models.push(model)
    const ok = model === 'eleven_flash_v2_5'

    return {
      value: {
        status: ok ? 200 : 400,
        ok,
        headers: {},
        text: ok ? JSON.stringify({ audio_base64: 'AAAA' }) : 'no such model',
      },
    }
  })
  let played = 0
  on('audio.play', () => {
    played++

    return { value: undefined }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'voice', text: 'Voice123' })

  expect(models).toEqual(['eleven_v4_turbo', 'eleven_flash_v2_5'])
  expect(played).toBe(1)
  expect(toasts.join('\n')).toContain('eleven_v4_turbo was refused (400)')
  await ui.unmount()
})

// The voice follows the turn unawaited: let that work finish.
const settle = async (): Promise<void> => {
  for (let i = 0; i < 500; i++) await Promise.resolve()
}

test('a short reply holding code is summarized, not read out', async ($, on) => {
  mock.store(on, { enabled: true, provider: 'system' })
  const asked: string[] = []
  on('model.complete', (_, e) => {
    asked.push(String(e.prompt))

    return {
      value: {
        isAnswered: true as const,
        text: 'I set the voice you picked.',
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    }
  })
  const spoken: string[] = []
  on('audio.speak', (_, e) => {
    spoken.push(e.text)

    return { value: { via: 'system' as const } }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const turn = { durationMs: 1, isAborted: false, reason: 'answer' } as const

  await $.turn.complete({
    ...turn,
    turnId: 'a',
    answer: 'Set the voice to `54Cze5LrTSyLgbO6Fhlc`.',
  })
  await settle()
  await $.turn.complete({
    ...turn,
    turnId: 'b',
    answer: 'Done, the tests pass.',
  })
  await settle()

  expect(asked.length).toBe(1)
  expect(spoken).toEqual(['I set the voice you picked.', 'Done, the tests pass.'])
})

test('with no voice at all the summary is shown as text', async ($, on) => {
  mock.store(on, { enabled: true, provider: 'system' })
  on('audio.speak', () => ({ deny: 'no synthesizer' }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))

  await $.turn.complete({
    durationMs: 1,
    isAborted: false,
    reason: 'answer',
    turnId: 'a',
    answer: 'Done, the tests pass.',
  })
  await settle()

  expect(toasts.at(-1)).toContain('Done, the tests pass.')
  expect(toasts.at(-1)).toContain('no synthesizer')
})
