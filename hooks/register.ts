import type { EngineInterface, Register } from 'claude-code'

const NAME = 'voice-summary'
// Kept in the mod's store, so the choices hold across sessions.
const ENABLED = 'enabled'
const PROVIDER = 'provider'
const VOICE = 'elevenlabs-voice'
const SYSTEM_VOICE = 'voice'

type Provider = 'elevenlabs' | 'system'
type Settings = { key: string; voiceId: string; model: string }

// A reply this short is spoken as it is, with no model call.
const SPEAK_AS_IS = 220
// What the summarizer reads of a very long reply.
const READ_LIMIT = 12000

const RULES = [
  'You turn an assistant reply into a spoken summary for the person who asked.',
  'Write one or two short sentences, at most 40 words, in plain conversational English.',
  'Lead with the outcome: what was done or found, and anything the person must do next.',
  'No markdown, lists, code, file paths, URLs or symbols: it will be read aloud.',
  'Say "I" for the assistant. Output the summary only.',
].join(' ')

// The utterance under way, cut off when a newer one starts or a prompt is sent.
let current: AbortController | undefined

const toPlain = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, '')
    .replace(/[*_~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const summarize = async (
  $: EngineInterface,
  answer: string,
  signal: AbortSignal,
): Promise<string> => {
  const plain = toPlain(answer)
  if (plain.length <= SPEAK_AS_IS) return plain

  const reply = await $.model.complete(
    {
      model: 'haiku',
      system: RULES,
      prompt: `Reply to summarize:\n\n${answer.slice(0, READ_LIMIT)}`,
      maxTokens: 150,
      timeoutMs: 20000,
    },
    { signal },
  )
  if (reply.isAnswered && reply.text.trim()) return toPlain(reply.text)

  // No summary came back: fall back to the reply's opening sentence.
  return plain.split(/(?<=[.!?])\s/)[0]?.slice(0, SPEAK_AS_IS) ?? ''
}

const providerOf = async ($: EngineInterface): Promise<Provider> =>
  (await $.store.get(PROVIDER)) === 'system' ? 'system' : 'elevenlabs'

// The ElevenLabs endpoint that answers JSON holding the audio as base64, so
// the clip can be read from a text response and handed to the player.
const speakElevenLabs = async (
  $: EngineInterface,
  text: string,
  settings: Settings,
  signal: AbortSignal,
): Promise<void> => {
  const key = settings.key || (await $.env.get('ELEVENLABS_API_KEY')) || ''
  if (!key) {
    throw new Error(
      'no ElevenLabs API key. Set ELEVENLABS_API_KEY, or the key in the mod options.',
    )
  }
  const stored = await $.store.get(VOICE)
  const voiceId =
    typeof stored === 'string' && stored ? stored : settings.voiceId

  const response = await $.http.fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`,
    {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: settings.model }),
      timeoutMs: 30000,
    },
  )
  if (!response.ok) {
    // The body names the cause (a bad key, an unknown voice, no credits left).
    throw new Error(
      `ElevenLabs answered ${response.status}: ${response.text.slice(0, 160)}`,
    )
  }
  const audio: unknown = JSON.parse(response.text)?.audio_base64
  if (typeof audio !== 'string' || !audio) {
    throw new Error('ElevenLabs answered with no audio')
  }
  if (signal.aborted) return

  await $.audio.play({ base64: audio, mime: 'audio/mpeg' }, { signal })
}

const speakSystem = async (
  $: EngineInterface,
  text: string,
  signal: AbortSignal,
): Promise<void> => {
  const voice = await $.store.get(SYSTEM_VOICE)
  await $.audio.speak(text, {
    ...(typeof voice === 'string' && voice ? { voice } : {}),
    signal,
  })
}

const speak = async (
  $: EngineInterface,
  answer: string,
  settings: Settings,
): Promise<void> => {
  current?.abort()
  const mine = new AbortController()
  current = mine

  try {
    const text = await summarize($, answer, mine.signal)
    if (!text || mine.signal.aborted) return

    if ((await providerOf($)) === 'system') {
      await speakSystem($, text, mine.signal)
    } else {
      try {
        await speakElevenLabs($, text, settings, mine.signal)
      } catch (error) {
        if (mine.signal.aborted) return
        // ElevenLabs could not speak: say why, and use the system voice so
        // the summary is still heard.
        const cause = error instanceof Error ? error.message : String(error)
        $.ui.toast(`Voice summary: ${cause} Using the system voice.`, {
          timeoutMs: 10000,
        })
        await speakSystem($, text, mine.signal)
      }
    }
  } catch (error) {
    if (!mine.signal.aborted) {
      const cause = error instanceof Error ? error.message : String(error)
      $.ui.toast(`Voice summary: ${cause}`, { timeoutMs: 10000 })
    }
  }
}

const isOn = async ($: EngineInterface): Promise<boolean> =>
  (await $.store.get(ENABLED)) === true

const shown = (text: string) => ({ text, isTextDisplayOnly: true as const })

export const register: Register = (on, options) => {
  const settings: Settings = {
    key: String(options.elevenlabs_api_key ?? ''),
    voiceId: String(options.elevenlabs_voice_id ?? '21m00Tcm4TlvDq8ikWAM'),
    model: String(options.elevenlabs_model ?? 'eleven_flash_v2_5'),
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: NAME,
      description:
        'Speak a brief summary of each reply: on, off, test, voice <id>, provider <elevenlabs|system>, or nothing to toggle',
      argumentHint: '[on|off|test|voice <id>|provider <elevenlabs|system>]',
    })
    if (await isOn($)) $.ui.status('voice summary on')

    return next(e)
  })

  on('command.run', { command: NAME }, async ($, e) => {
    const [word = '', ...rest] = e.args.trim().split(/\s+/)
    const action = word.toLowerCase()
    const value = rest.join(' ')

    if (action === 'voice') {
      const system = (await providerOf($)) === 'system'
      await $.store.set(system ? SYSTEM_VOICE : VOICE, value)
      const which = system ? 'system' : 'ElevenLabs'

      return shown(
        value
          ? `Voice summaries will use the ${which} voice "${value}".`
          : `Voice summaries will use the default ${which} voice.`,
      )
    }

    if (action === 'provider') {
      if (value !== 'elevenlabs' && value !== 'system') {
        return shown(`Usage: /${NAME} provider <elevenlabs|system>`)
      }
      await $.store.set(PROVIDER, value)

      return shown(
        value === 'system'
          ? 'Voice summaries will use the system voice.'
          : 'Voice summaries will use ElevenLabs.',
      )
    }

    if (action === 'test') {
      void speak($, 'Voice summary is working.', settings)

      return shown(`Speaking a test line with ${await providerOf($)}.`)
    }

    if (action !== '' && action !== 'on' && action !== 'off') {
      return shown(
        `Usage: /${NAME} [on|off|test|voice <id>|provider <elevenlabs|system>]`,
      )
    }

    const turnOn = action === '' ? !(await isOn($)) : action === 'on'
    await $.store.set(ENABLED, turnOn)
    $.ui.status(turnOn ? 'voice summary on' : undefined)
    if (!turnOn) current?.abort()

    return shown(
      turnOn
        ? 'Voice summaries are on: each reply will be summarized aloud.'
        : 'Voice summaries are off.',
    )
  })

  // A new prompt cuts off the summary of the reply before it.
  on('prompt.submit', async ($, e, next) => {
    current?.abort()

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // Only the main conversation's finished answers are spoken, not subagents'.
    if (e.agentId || e.reason !== 'answer' || !e.answer.trim()) return result
    if (!(await isOn($))) return result

    // Not awaited: the turn ends at once and the voice follows.
    void speak($, e.answer, settings)

    return result
  })
}
