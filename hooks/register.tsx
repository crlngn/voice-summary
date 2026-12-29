import type { EngineInterface, Register } from 'claude-code'

const NAME = 'voice-summary'
// The command that speaks the last reply's summary when asked, on or off.
const SPEAK = 'speak'
// Kept in the mod's store, so the choices hold across sessions.
const ENABLED = 'enabled'
// `ask`: each reply's summary is offered in a dialog and spoken on a yes.
// Anything else: spoken by itself.
const MODE = 'mode'
const READ_IT = 'Read it'
const PROVIDER = 'provider'
const VOICE = 'elevenlabs-voice'
const SYSTEM_VOICE = 'voice'
// The dialog that asks for the ElevenLabs key.
const KEY_PANE = 'voice-summary-key'
// Where the key from the dialog is kept: the mod's own store.
const KEY = 'elevenlabs-key'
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
// What the person first asked in this session, and the few words made from it
// that name the session aloud when several sessions are speaking.
let firstPrompt = ''
let label = ''
// The main conversation's last finished reply, for /speak.
let lastAnswer = ''
// True while the mod's own "read it?" dialog is open, so the hook that reads
// Claude's questions aloud leaves it alone.
let isOffering = false

class MissingKey extends Error {
  constructor() {
    super('no ElevenLabs API key.')
  }
}

// What was pasted, down to the key: a `NAME=value` line loses its name, and
// quotes around the value are taken off.
const toKey = (typed: string): string =>
  typed
    .trim()
    .replace(/^(export\s+)?[A-Za-z_]+\s*=\s*/, '')
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim()

// The key comes from the mod's options, else from what the dialog saved.
const findKey = async (
  $: EngineInterface,
  settings: Settings,
): Promise<string> => {
  if (settings.key) return settings.key
  const saved = await $.store.get(KEY)

  return typeof saved === 'string' ? saved : ''
}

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

// One voice at a time across sessions. The store is shared by every session,
// so the one that speaks holds a lease in it and the others wait their turn.
const TURN = 'speaking'
// `working:<session id>` holds when that session's turn started, while it runs.
const WORKING = 'working:'
// How long a lease holds if its session never gives it back.
const LEASE_MS = 90_000
// How long a session waits for the others before it speaks over them.
const QUEUE_MS = 120_000
const POLL_MS = 400
// Another session that spoke this recently makes this one say which it is.
const RECENT_MS = 120_000
// A session marked as working for longer than this is taken to have gone.
const STALE_MS = 30 * 60_000

type Lease = { owner: string; until: number }

const toLease = (value: unknown): Lease | undefined => {
  const lease = value as Partial<Lease> | null | undefined

  return typeof lease?.owner === 'string' && typeof lease.until === 'number'
    ? { owner: lease.owner, until: lease.until }
    : undefined
}

// Waits until no other session is speaking and takes the lease. Answers
// whether another session is speaking or spoke a moment ago.
const takeTurn = async (
  $: EngineInterface,
  signal: AbortSignal,
): Promise<boolean> => {
  const me = await $.session.id()
  const startedAt = await $.clock.now()
  let isShared = false
  for (;;) {
    const now = await $.clock.now()
    const held = await $.store.get(TURN, { isVersioned: true })
    const lease = toLease(held.value)
    const isTheirs = lease !== undefined && lease.owner !== me
    if (isTheirs && now - lease.until < RECENT_MS) isShared = true
    if (!isTheirs || lease.until <= now || now - startedAt >= QUEUE_MS) {
      const taken = await $.store.set(
        TURN,
        { owner: me, until: now + LEASE_MS },
        { ifVersion: held.version },
      )
      if (taken.isSet) return isShared
    } else {
      await $.clock.sleep(POLL_MS, { signal })
    }
  }
}

// Gives the lease back, leaving who spoke last and when.
const endTurn = async ($: EngineInterface): Promise<void> => {
  const me = await $.session.id()
  const held = await $.store.get(TURN, { isVersioned: true })
  if (toLease(held.value)?.owner !== me) return
  await $.store.set(
    TURN,
    { owner: me, until: await $.clock.now() },
    { ifVersion: held.version },
  )
}

// Whether any other session has a turn running.
const othersWork = async ($: EngineInterface): Promise<boolean> => {
  const mine = WORKING + (await $.session.id())
  const now = await $.clock.now()
  let isFound = false
  for (const key of await $.store.keys()) {
    if (!key.startsWith(WORKING) || key === mine) continue
    if (now - Number(await $.store.get(key)) < STALE_MS) isFound = true
    else await $.store.delete(key)
  }

  return isFound
}

const LABEL_RULES = [
  'You name a work session so a person hears which one is speaking.',
  'Answer with two to four plain lower-case words for what the work is about, such as "invoice export" or "login page redesign".',
  'No code, file names, punctuation or quotes. Output the words only.',
].join(' ')

// A few words that name this session aloud: made once from what was first
// asked, else the folder the session runs in.
const nameOf = async (
  $: EngineInterface,
  answer: string,
  signal: AbortSignal,
): Promise<string> => {
  if (label) return label
  try {
    const reply = await $.model.complete(
      {
        model: 'haiku',
        system: LABEL_RULES,
        prompt: `What the person first asked:\n\n${firstPrompt.slice(0, 2000)}\n\nThe latest reply:\n\n${answer.slice(0, 2000)}`,
        maxTokens: 20,
        timeoutMs: 10000,
      },
      { signal },
    )
    const words = reply.isAnswered
      ? toPlain(reply.text)
          .replace(/[^\p{L}\p{N} ]/gu, '')
          .trim()
          .toLowerCase()
      : ''
    if (words && words.split(' ').length <= 5) {
      label = words

      return label
    }
  } catch {
    // No name came back: the folder's name is used.
  }

  return (await $.session.cwd()).split(/[\\/]/).filter(Boolean).pop() ?? ''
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
  let hasTurn = false
  try {
    text = isVerbatim ? answer : await summarize($, answer, mine.signal)
    if (!text || mine.signal.aborted) return

    // Wait for any other session to finish speaking. The store failing is no
    // reason to stay silent: the summary is then spoken at once.
    let isShared = false
    try {
      isShared = await othersWork($)
      isShared = (await takeTurn($, mine.signal)) || isShared
      hasTurn = true
    } catch {
      if (mine.signal.aborted) return
    }
    // With several sessions speaking, say which one this is.
    if (isShared && !isVerbatim) {
      const name = await nameOf($, answer, mine.signal)
      if (mine.signal.aborted) return
      if (name) text = `From the ${name} session: ${text}`
    }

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
  } finally {
    // The next session in line may speak.
    if (hasTurn) await endTurn($).catch(() => undefined)
  }
}

// A line spoken exactly as given: a test phrase, a voice sample.
const speakLine = (
  $: EngineInterface,
  line: string,
  settings: Settings,
): Promise<void> => speak($, line, settings, true)

// The last reply to speak when asked: the one this session saw finish, else
// the newest reply in the conversation (after a restart or a reload).
const lastReply = async ($: EngineInterface): Promise<string> => {
  if (lastAnswer) return lastAnswer
  const rows = await $.session.messages({ last: 30 })
  if ('deny' in rows) return ''

  return (
    [...rows].reverse().find(row => row.role === 'assistant' && row.text.trim())
      ?.text ?? ''
  )
}

// Speaks the last reply's summary now, whether summaries are on or off.
const speakLast = async (
  $: EngineInterface,
  settings: Settings,
): Promise<{ text: string; isTextDisplayOnly: true }> => {
  const answer = await lastReply($)
  if (!answer.trim()) return shown('There is no reply to summarize yet.')
  void speak($, answer, settings)

  return shown('Speaking a summary of the last reply.')
}

const isAskMode = async ($: EngineInterface): Promise<boolean> =>
  (await $.store.get(MODE)) !== 'auto'

// Asks whether to read the reply's summary, and speaks it on a yes. A dialog
// that is dismissed, or that no one can be shown, speaks nothing.
const offer = async (
  $: EngineInterface,
  answer: string,
  settings: Settings,
): Promise<void> => {
  let choice = ''
  isOffering = true
  try {
    choice = await $.ui.ask('Read a summary of this reply out loud?', {
      options: [READ_IT, 'Skip'],
      header: 'Voice',
    })
  } catch {
    return
  } finally {
    isOffering = false
  }
  if (choice === READ_IT) await speak($, answer, settings)
}

const isOn = async ($: EngineInterface): Promise<boolean> =>
  (await $.store.get(ENABLED)) === true

const shown = (text: string) => ({ text, isTextDisplayOnly: true as const })

export const register: Register = (on, options) => {
  const settings: Settings = {
    key: String(options.elevenlabs_api_key ?? ''),
    voiceId: String(options.elevenlabs_voice_id ?? 'ogwqBH5bbF03DSbNiRNN'),
    model: String(options.elevenlabs_model ?? 'eleven_v4_turbo'),
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: NAME,
      description:
        'Speak a brief summary of each reply: on, ask, off, last, test [phrase], key, voice <id> [phrase], provider <elevenlabs|system>, or nothing to toggle',
      argumentHint:
        '[on|ask|auto|off|last|test [phrase]|key|voice <id> [phrase]|provider <elevenlabs|system>]',
    })
    await $.command.register({
      name: SPEAK,
      description: 'Speak a summary of the last reply, now',
    })
    if (await isOn($)) {
      $.ui.status(
        (await isAskMode($)) ? 'voice summary asks first' : 'voice summary on',
      )
    }

    return next(e)
  })

  on('command.run', { command: SPEAK }, $ => speakLast($, settings))

  on('command.run', { command: NAME }, async ($, e) => {
    const [word = '', ...rest] = e.args.trim().split(/\s+/)
    const action = word.toLowerCase()
    const value = rest.join(' ')

    if (action === 'last') return speakLast($, settings)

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

    if (!['', 'on', 'ask', 'auto', 'off'].includes(action)) {
      return shown(
        `Usage: /${NAME} [on|ask|auto|off|last|test [phrase]|key|voice <id> [phrase]|provider <elevenlabs|system>]`,
      )
    }

    const turnOn =
      action === '' ? !(await isOn($)) : action !== 'off'
    await $.store.set(ENABLED, turnOn)
    // `ask` and `auto` choose how; `on` and a bare toggle keep the way last
    // chosen, which is asking first until `auto` is picked.
    if (action === 'auto') await $.store.set(MODE, 'auto')
    if (action === 'ask') await $.store.set(MODE, 'ask')
    const asks = turnOn && (await isAskMode($))
    $.ui.status(
      turnOn ? (asks ? 'voice summary asks first' : 'voice summary on') : undefined,
    )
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
      asks
        ? 'Voice summaries ask first: after each reply, a dialog offers to read its summary.'
        : turnOn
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
        if (key) {
          await $.store.set(KEY, key)
          saved.push('key saved')
        }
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
          The key is saved on this computer in the mod's own store, and stays
          out of the conversation. Fill the voice ID before
          saving if you want one. Escape closes this and keeps the system
          voice.
        </Text>
      </Box>
    )
  })

  // A new prompt cuts off the summary of the reply before it.
  on('prompt.submit', async ($, e, next) => {
    current?.abort()
    if (!firstPrompt) firstPrompt = e.text
    // Marked as working, so other sessions that speak say which they are.
    try {
      await $.store.set(WORKING + (await $.session.id()), await $.clock.now())
    } catch {
      // Unmarked, the others just do not name themselves.
    }

    return next(e)
  })

  // A question put to the person mid-turn is no finished answer, so the turn's
  // end does not speak it: it is spoken as its dialog opens. The call itself
  // is passed on untouched.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    // Not the mod's own dialog, and nothing by itself when it asks first.
    if (e.agentId || isOffering || !(await isOn($))) return next(e)
    if (await isAskMode($)) return next(e)

    const asked = e.questions
      .map(one => one.question.trim())
      .filter(Boolean)
      .join(' ')
    let mine: AbortController | undefined
    if (asked) {
      void speak($, asked, settings)
      mine = current
    }
    try {
      return await next(e)
    } finally {
      // Answered or dismissed: the question need not be finished.
      mine?.abort()
    }
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!e.agentId) {
      // The main turn is over: this session is no longer working.
      try {
        await $.store.delete(WORKING + (await $.session.id()))
      } catch {
        // Left marked, it lapses by itself.
      }
    }
    // Only the main conversation's finished answers are spoken, not subagents'.
    if (e.agentId || e.reason !== 'answer' || !e.answer.trim()) return result
    lastAnswer = e.answer
    if (!(await isOn($))) return result

    // Not awaited: the turn ends at once and the voice, or the offer, follows.
    if (await isAskMode($)) void offer($, e.answer, settings)
    else void speak($, e.answer, settings)

    return result
  })
}
