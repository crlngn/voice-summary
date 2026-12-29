import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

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

test('a pasted key is kept by the mod and sent only to ElevenLabs', async ($, on) => {
  const session = mock.session(on)
  mock.store(on)
  const sent: string[] = []
  const hosts: string[] = []
  const toasts: string[] = []
  const logs: string[] = []
  let closed = 0
  let played = 0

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
    hosts.push(new URL(e.url).host)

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
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.input({ key: 'key', text: `  SOME_NAME="${TYPED}" ` })

    // The saved key is the one ElevenLabs is then called with.
    expect(sent.at(-1)).toBe(TYPED)
    await ui.unmount()
  }

  expect(closed).toBe(2)
  expect(played).toBe(2)
  expect(new Set(hosts)).toEqual(new Set(['api.elevenlabs.io']))
  // Nothing of the key reaches the conversation, a toast or a log line.
  expect(JSON.stringify(session)).not.toContain(TYPED)
  expect(toasts.join('\n')).not.toContain(TYPED)
  expect(logs.join('\n')).not.toContain(TYPED)
})

test('an empty submit saves nothing', async ($, on) => {
  let closed = 0
  on('ui.close', () => {
    closed++

    return { value: undefined }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'key', text: '   ' })

  // The dialog stays open: nothing was saved.
  expect(closed).toBe(0)
  await ui.unmount()
})

test('a voice ID typed beside the key is stored with it', async ($, on) => {
  mock.store(on)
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

  expect(urls.at(-1)).toContain('/text-to-speech/Voice123/')
  await ui.unmount()
})

test('a model ElevenLabs refuses is spoken with flash', async ($, on) => {
  mock.store(on, { 'elevenlabs-key': TYPED })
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
  mock.store(on, { enabled: true, mode: 'auto', provider: 'system' })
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
  mock.store(on, { enabled: true, mode: 'auto', provider: 'system' })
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

test('a question asked in a dialog is spoken as it opens', async ($, on) => {
  mock.store(on, { enabled: true, mode: 'auto', provider: 'system' })
  const spoken: string[] = []
  on('audio.speak', (_, e) => {
    spoken.push(e.text)

    return { value: { via: 'system' as const } }
  })
  let passed: unknown
  // The dialog stays open a while before the person answers.
  on('tool.call', async (_, e) => {
    passed = e
    await settle()

    return { result: {} }
  })

  await $.tool.call({
    tool: 'AskUserQuestion',
    questions: [
      {
        question: 'Should I push it?',
        header: 'Push',
        options: [
          { label: 'Yes', description: 'Push now' },
          { label: 'No', description: 'Wait' },
        ],
        multiSelect: false,
      },
    ],
  })
  await settle()

  expect(spoken).toEqual(['Should I push it?'])
  // The call reaches the engine as it was asked.
  expect(JSON.stringify(passed)).toContain('Should I push it?')
})

// The summarizer and the session namer are both the model: told apart by
// their instructions.
const modelStandIn = (e: { system?: unknown }) => ({
  value: {
    isAnswered: true as const,
    text: String(e.system).includes('name a work session')
      ? 'Voice plugin.'
      : 'I finished the work.',
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  },
})

test('a summary waits while another session is speaking', async ($, on) => {
  const clock = mock.clock(on)
  // Another session holds the turn to speak for five more seconds.
  mock.store(on, {
    enabled: true,
    mode: 'auto',
    provider: 'system',
    speaking: { owner: 'another-session', until: 5000 },
  })
  on('session.id', () => ({ value: 'this-session' }))
  on('model.complete', (_, e) => modelStandIn(e))
  const spoken: string[] = []
  on('audio.speak', (_, e) => {
    spoken.push(e.text)

    return { value: { via: 'system' as const } }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))

  await $.turn.complete({
    durationMs: 1,
    isAborted: false,
    reason: 'answer',
    turnId: 'a',
    answer: 'Done, the tests pass.',
  })
  await clock.advance(4000)
  await settle()
  expect(spoken).toEqual([])

  await clock.advance(2000)
  await settle()
  // It waited for another session, so it says which session this is.
  expect(spoken).toEqual(['From the voice plugin session: Done, the tests pass.'])
})

test('a session says which it is only while another one is working', async ($, on) => {
  const clock = mock.clock(on)
  // Another session started a turn at the clock's start and never ended it.
  mock.store(on, {
    enabled: true,
    mode: 'auto',
    provider: 'system',
    'working:another-session': 0,
  })
  on('session.id', () => ({ value: 'this-session' }))
  on('model.complete', (_, e) => modelStandIn(e))
  const spoken: string[] = []
  on('audio.speak', (_, e) => {
    spoken.push(e.text)

    return { value: { via: 'system' as const } }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const turn = { durationMs: 1, isAborted: false, reason: 'answer' } as const

  await $.turn.complete({ ...turn, turnId: 'a', answer: 'Done, the tests pass.' })
  await clock.settle()
  await settle()
  expect(spoken).toEqual(['From the voice plugin session: Done, the tests pass.'])

  // An hour on, the other session is taken to have gone: no name is said.
  await clock.advance(60 * 60 * 1000)
  await $.turn.complete({ ...turn, turnId: 'b', answer: 'All good here.' })
  await clock.settle()
  await settle()
  expect(spoken[1]).toBe('All good here.')
})

test('/speak summarizes the last reply while summaries are off', async ($, on) => {
  mock.store(on, { provider: 'system' })
  const spoken: string[] = []
  on('audio.speak', (_, e) => {
    spoken.push(e.text)

    return { value: { via: 'system' as const } }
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
  // Off: the turn's end speaks nothing by itself.
  expect(spoken).toEqual([])

  await $.command.run({
    command: 'speak',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })
  await settle()
  expect(spoken).toEqual(['Done, the tests pass.'])
})

// Summaries set to ask first, and a dialog that answers with `choice`.
const askFirst = async (
  $: Parameters<TestBody>[0],
  on: Parameters<TestBody>[1],
  choice: string,
) => {
  mock.store(on, { enabled: true, provider: 'system' })
  const spoken: string[] = []
  const asked: string[] = []
  on('audio.speak', (_, e) => {
    spoken.push(e.text)

    return { value: { via: 'system' as const } }
  })
  on('tool.call', (_, e) => {
    const question =
      e.tool === 'AskUserQuestion' ? (e.questions[0]?.question ?? '') : ''
    asked.push(question)

    return { result: { answers: { [question]: choice } } }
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

  return { spoken, asked }
}

test('asking first, a yes in the dialog speaks the summary', async ($, on) => {
  const { spoken, asked } = await askFirst($, on, 'Read it')

  expect(asked).toEqual(['Read a summary of this reply out loud?'])
  // The mod's own question is not read aloud, only the summary.
  expect(spoken).toEqual(['Done, the tests pass.'])
})

test('asking first, a skip in the dialog speaks nothing', async ($, on) => {
  const { spoken, asked } = await askFirst($, on, 'Skip')

  expect(asked.length).toBe(1)
  expect(spoken).toEqual([])
})
