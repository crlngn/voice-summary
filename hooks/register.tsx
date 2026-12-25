import type { EngineInterface, Register } from 'claude-code'

const NAME = 'voice-summary'
// Kept in the mod's store, so the choices hold across sessions.
const ENABLED = 'enabled'
const PROVIDER = 'provider'
const VOICE = 'elevenlabs-voice'
const SYSTEM_VOICE = 'voice'
// The dialog that asks for the ElevenLabs key.
const KEY_PANE = 'voice-summary-key'
const KEY_NAME = 'ELEVENLABS_API_KEY'
const KEY_FILE = '.env.local'
// The model tried again with when ElevenLabs refuses the chosen one.
const SAFE_MODEL = 'eleven_flash_v2_5'

type Provider = 'elevenlabs' | 'system'
type Settings = { key: string; voiceId: string; model: string }

// A reply this short, holding no code, is spoken as it is, with no model call.
const SPEAK_AS_IS = 220
// What the summarizer reads of a very long reply.
const READ_LIMIT = 12000

const RULES = [
  'You turn an assistant reply into a spoken summary for the person who asked. It is read aloud by a voice, so write for the ear.',
  'Write one or two short sentences, at most 40 words, in plain conversational English.',
  'Lead with the outcome: what was done or found, and anything the person must do next.',
  'Never read out code or anything written for a machine: no commands, slash commands, file names, paths, URLs, IDs, hashes, version numbers, model or variable names, key names or flags.',
  'Describe such a thing by what it is instead: "the command I gave you", "the voice you picked", "the settings file", "the latest commit", "the repository".',
  'Say that a command, link or code is in the reply to read, when the person needs it, without saying what it is.',
  'No markdown, lists, symbols, abbreviations or quoted strings. Write numbers as a person would say them.',
  'Say "I" for the assistant. Output the summary only.',
].join(' ')

// The utterance under way, cut off when a newer one starts or a prompt is sent.
let current: AbortController | undefined
// Whether the key dialog has opened by itself in this session: it asks once,
// and /voice-summary key opens it again.
let hasAsked = false
// What the dialog's fields hold as the person types, read when they save.
let typedKey = ''
let typedVoice = ''

class MissingKey extends Error {
  constructor() {
    super('no ElevenLabs API key.')
  }
}

// The key lives in .env.local in the mod's data folder, which is kept across
// updates and is outside the mod's own (watched, shared) folder.
const keyFilePath = async ($: EngineInterface): Promise<string> => {
  const env = await $.process.hookEnv()
  const folder = env.CLAUDE_PLUGIN_DATA
  if (!folder) throw new Error('the mod has no data folder to keep the key in')

  return `${folder}/${KEY_FILE}`
}

const readKeyFile = async ($: EngineInterface): Promise<string> => {
  try {
    return await $.fs.read(await keyFilePath($))
  } catch {
    // No file yet.
    return ''
  }
}

const isKeyLine = (line: string): boolean =>
  /^\s*(export\s+)?ELEVENLABS_API_KEY\s*=/.test(line)

const savedKey = async ($: EngineInterface): Promise<string> => {
  const line = (await readKeyFile($)).split('\n').findLast(isKeyLine)
  if (!line) return ''

  return line
    .slice(line.indexOf('=') + 1)
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
}

// Writes the key, keeping every other line of the file.
const saveKey = async ($: EngineInterface, key: string): Promise<string> => {
  const path = await keyFilePath($)
  const kept = (await readKeyFile($))
    .split('\n')
    .filter(line => line.trim() !== '' && !isKeyLine(line))
  await $.fs.write(path, [...kept, `${KEY_NAME}=${key}`, ''].join('\n'))

  return path
}

// What was pasted, down to the key: a whole `NAME=value` line and quotes
// around the value are taken off.
const toKey = (typed: string): string =>
  typed
    .trim()
    .replace(/^(export\s+)?ELEVENLABS_API_KEY\s*=\s*/, '')
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim()

const findKey = async (
  $: EngineInterface,
  settings: Settings,
): Promise<string> =>
  settings.key ||
  (await savedKey($)) ||
  (await $.env.get('ELEVENLABS_API_KEY')) ||
  ''

const openKeyDialog = async ($: EngineInterface): Promise<boolean> => {
  typedKey = ''
  typedVoice = ''
  const opened = await $.ui.open({
    id: KEY_PANE,
    title: 'ElevenLabs API key',
    focus: true,
    closeOnEscape: true,
    holdToasts: true,
    rows: 10,
  })

  return opened.isPlaced
}

const toPlain = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, '')
    .replace(/[*_~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

// Whether a reply holds what a voice should not read as written: code, a
// command, a path, a link, or an ID-like run of letters and digits.
const hasCode = (text: string): boolean =>
  /`|https?:\/\/|(^|\s)[~.]?\/[\w.-]+|\w\/\w|\w\.\w{2,4}\b|[_=<>{}\[\]#@$\\]|\b(?=\w*\d)(?=\w*[A-Za-z])\w{6,}\b/.test(
    text,
  )

// Without the model: the reply's opening sentence, with its code taken out.
const opening = (answer: string): string =>
  toPlain(answer.replace(/`[^`]*`/g, ' '))
    .split(/(?<=[.!?:])\s/)[0]
    ?.slice(0, SPEAK_AS_IS) ?? ''

const summarize = async (
  $: EngineInterface,
  answer: string,
  signal: AbortSignal,
): Promise<string> => {
  const plain = toPlain(answer)
  // Short and already speech: spoken as it is, with no model call.
  if (plain.length <= SPEAK_AS_IS && !hasCode(answer)) return plain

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
  return opening(answer)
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
  const key = await findKey($, settings)
  if (!key) throw new MissingKey()
  const stored = await $.store.get(VOICE)
  const voiceId =
    typeof stored === 'string' && stored ? stored : settings.voiceId

  const ask = (model: string) =>
    $.http.fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`,
      {
        method: 'POST',
        headers: { 'xi-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ text, model_id: model }),
        timeoutMs: 30000,
      },
    )
  // The body names the cause (a bad key, an unknown voice, no credits left).
  const refusal = (answer: { status: number; text: string }) =>
    new Error(`ElevenLabs answered ${answer.status}: ${answer.text.slice(0, 160)}`)

  let response = await ask(settings.model)
  // A request the chosen model refuses (not the key: 401) is tried once more
  // with the model every account and this endpoint take.
  if (
    !response.ok &&
    response.status !== 401 &&
    response.status < 500 &&
    settings.model !== SAFE_MODEL
  ) {
    const first = response
    response = await ask(SAFE_MODEL)
    if (!response.ok) throw refusal(first)
    $.ui.toast(
      `Voice summary: ${settings.model} was refused (${first.status}), spoken with ${SAFE_MODEL}.`,
      { timeoutMs: 10000 },
    )
  }
  if (!response.ok) throw refusal(response)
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
  isVerbatim = false,
): Promise<void> => {
  current?.abort()
  const mine = new AbortController()
  current = mine

  // What was to be said, kept so it can be shown when no voice can say it.
  let text = ''
  try {
    text = isVerbatim ? answer : await summarize($, answer, mine.signal)
    if (!text || mine.signal.aborted) return

    if ((await providerOf($)) === 'system') {
      await speakSystem($, text, mine.signal)
    } else {
      try {
        await speakElevenLabs($, text, settings, mine.signal)
      } catch (error) {
        if (mine.signal.aborted) return
        // ElevenLabs could not speak: use the system voice so the summary is
        // still heard, and with no key, ask for one (once by itself).
        if (error instanceof MissingKey && !hasAsked) {
          hasAsked = true
          void openKeyDialog($)
        } else {
          const cause = error instanceof Error ? error.message : String(error)
          $.ui.toast(`Voice summary: ${cause} Using the system voice.`, {
            timeoutMs: 10000,
          })
        }
        await speakSystem($, text, mine.signal)
      }
    }
  } catch (error) {
    if (!mine.signal.aborted) {
      const cause = error instanceof Error ? error.message : String(error)
      // No voice could speak: the summary is shown as text instead.
      $.ui.toast(
        text
          ? `Voice summary (not spoken: ${cause}): ${text}`
          : `Voice summary: ${cause}`,
        { timeoutMs: 15000 },
      )
    }
  }
}

// A line spoken exactly as given: a test phrase, a voice sample.
const speakLine = (
  $: EngineInterface,
  line: string,
  settings: Settings,
): Promise<void> => speak($, line, settings, true)

const isOn = async ($: EngineInterface): Promise<boolean> =>
  (await $.store.get(ENABLED)) === true

const shown = (text: string) => ({ text, isTextDisplayOnly: true as const })

export const register: Register = (on, options) => {
  const settings: Settings = {
    key: String(options.elevenlabs_api_key ?? ''),
    voiceId: String(options.elevenlabs_voice_id ?? 'uYXf8XasLslADfZ2MB4u'),
    model: String(options.elevenlabs_model ?? 'eleven_v4_turbo'),
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: NAME,
      description:
        'Speak a brief summary of each reply: on, off, test [phrase], key, voice <id> [phrase], provider <elevenlabs|system>, or nothing to toggle',
      argumentHint:
        '[on|off|test [phrase]|key|voice <id> [phrase]|provider <elevenlabs|system>]',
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
      // An ElevenLabs voice is its ID alone, and what follows it is a phrase
      // to try it with. A system voice's name may hold spaces.
      const [id = '', ...words] = system ? [value] : rest
      const phrase = words.join(' ')
      await $.store.set(system ? SYSTEM_VOICE : VOICE, id)
      const which = system ? 'system' : 'ElevenLabs'
      // A sample, so the voice is heard as it is chosen.
      void speakLine($, phrase || 'This is how your summaries will sound.', settings)

      return shown(
        id
          ? `Voice summaries will use the ${which} voice "${id}".`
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

    if (action === 'key') {
      hasAsked = true

      return shown(
        (await openKeyDialog($))
          ? 'Asking for the ElevenLabs API key in a dialog.'
          : 'The key dialog could not be shown here.',
      )
    }

    if (action === 'test') {
      void speakLine($, value || 'Voice summary is working.', settings)

      return shown(`Speaking a test line with ${await providerOf($)}.`)
    }

    if (action !== '' && action !== 'on' && action !== 'off') {
      return shown(
        `Usage: /${NAME} [on|off|test [phrase]|key|voice <id> [phrase]|provider <elevenlabs|system>]`,
      )
    }

    const turnOn = action === '' ? !(await isOn($)) : action === 'on'
    await $.store.set(ENABLED, turnOn)
    $.ui.status(turnOn ? 'voice summary on' : undefined)
    if (!turnOn) current?.abort()
    // Turned on for ElevenLabs with no key anywhere: ask for it now.
    if (
      turnOn &&
      (await providerOf($)) === 'elevenlabs' &&
      !(await findKey($, settings))
    ) {
      hasAsked = true
      void openKeyDialog($)
    }

    return shown(
      turnOn
        ? 'Voice summaries are on: each reply will be summarized aloud.'
        : 'Voice summaries are off.',
    )
  })

  // The key dialog. What is typed goes from the field to the key file: it is
  // not sent as a prompt, shown back, logged or put in the conversation.
  on('ui.render', { component: 'Pane', requestId: KEY_PANE }, async ($, e) => {
    const { Box, Text, Input, Button } = $.ui.resolve(e)

    // Saves what the fields hold: a key, a voice ID, or both. With a key
    // already saved, a voice ID alone is enough.
    const save = async (): Promise<void> => {
      const key = toKey(typedKey)
      const voice = typedVoice.trim()
      if (!key && !voice) return
      if (voice && !/^[A-Za-z0-9]+$/.test(voice)) {
        $.ui.toast('Voice summary: a voice ID is letters and digits only.', {
          timeoutMs: 10000,
        })

        return
      }
      if (!key && !(await findKey($, settings))) {
        $.ui.toast('Voice summary: paste the API key too.', {
          timeoutMs: 10000,
        })

        return
      }
      try {
        const saved: string[] = []
        if (key) saved.push(`key saved to ${await saveKey($, key)}`)
        if (voice) {
          await $.store.set(VOICE, voice)
          saved.push(`voice set to ${voice}`)
        }
        await $.ui.close({ id: KEY_PANE })
        $.ui.toast(`ElevenLabs ${saved.join(', ')}`, { timeoutMs: 10000 })
        void speak($, 'Voice summary is working.', settings)
      } catch (error) {
        const cause = error instanceof Error ? error.message : String(error)
        $.ui.toast(`Voice summary: not saved: ${cause}`, {
          timeoutMs: 10000,
        })
      }
    }

    return (
      <Box flexDirection="column" gap={1}>
        <Text>
          Voice summaries need an ElevenLabs API key to speak with an
          ElevenLabs voice. Paste yours to save it.
        </Text>
        <Input
          key="key"
          label="API key"
          placeholder="sk_..."
          submitLabel="save"
          autoFocus
          onInput={typed => {
            typedKey = typed
          }}
          onSubmit={typed => {
            typedKey = typed
            void save()
          }}
        />
        <Input
          key="voice"
          label="Voice ID (optional)"
          placeholder="from your ElevenLabs voice library"
          submitLabel="save"
          onInput={typed => {
            typedVoice = typed
          }}
          onSubmit={typed => {
            typedVoice = typed
            void save()
          }}
        />
        <Box flexDirection="row" justifyContent="flex-end">
          <Button key="save" label="Save" onPress={() => void save()} />
        </Box>
        <Text dimColor>
          The key is saved on this computer in {KEY_FILE}, in the mod's data
          folder, and stays out of the conversation. Fill the voice ID before
          saving if you want one. Escape closes this and keeps the system
          voice.
        </Text>
      </Box>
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
