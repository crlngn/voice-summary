# voice-summary

A Claude Code mod that speaks a brief summary of each reply aloud. When a turn
ends, the reply is condensed to one or two spoken sentences and read with an
ElevenLabs voice, or with the system voice (`say` on macOS).

## Use

| Command | What it does |
| --- | --- |
| `/voice-summary` | Toggles spoken summaries on or off |
| `/voice-summary on` / `off` | Turns them on or off |
| `/voice-summary ask` | Turns them on, asking first: after each reply a dialog offers to read its summary. This is how they start |
| `/voice-summary auto` | Turns them on, speaking each summary without asking |
| `/speak` or `/voice-summary last` | Speaks a summary of the last reply now, even with summaries off |
| `/voice-summary test [phrase]` | Speaks a test line, or the phrase you give |
| `/voice-summary key` | Opens the dialog that saves the ElevenLabs API key |
| `/voice-summary voice <id> [phrase]` | Sets the voice for the current provider and speaks a sample, or the phrase you give |
| `/voice-summary provider <elevenlabs\|system>` | Chooses who speaks |

Sending a new prompt cuts off a summary that is still being spoken.

Summaries ask first unless you choose otherwise: when a reply finishes, a
dialog asks "Read a summary of this reply out loud?", and nothing is spoken
unless you choose "Read it". This helps with several sessions open, since
each one waits for your answer in its own window. While asking first, the mod
does not read Claude's own question dialogs aloud. `/voice-summary auto`
speaks every summary without asking, and `/voice-summary ask` goes back. To
skip the dialog too, leave summaries off and type `/speak` after a reply you
want read.

## Several sessions at once

Summaries from different sessions take turns: a session that finishes while
another is speaking waits until that one is done, for up to two minutes. The
order between sessions that are waiting is not fixed.

While another session is working, or spoke in the last two minutes, a summary
starts by saying which session it comes from, such as "From the invoice export
session". The name is a few words a Claude model makes once from what you
first asked in that session; when none comes back, it is the name of the
session's folder. Alone, a session says no name.

## Setup

ElevenLabs needs an API key. Set it in the mod's options, or paste it into
the mod's own dialog: with no key, the dialog opens the first time the mod
would speak and when summaries are turned on, and `/voice-summary key` opens
it at any time. A key pasted there is kept in the mod's own store on your
computer. It is not sent as a prompt and does not enter the conversation.

The mod does not read the key, or anything else, from your environment
variables.

The dialog also has an optional voice ID field: paste an ID from your
ElevenLabs voice library to use that voice. `/voice-summary voice <id>` changes
it later and speaks a sample. The voice ID and the speech model are options
too.

With no key, or when ElevenLabs cannot speak, the summary is read with the
system voice instead. With no voice at all, it is shown as text.

## What it runs, sends and stores

**Hosts.** The mod contacts one outside host, `api.elevenlabs.io`, over HTTPS,
at one address: the text-to-speech endpoint for the chosen voice. It fetches
nothing else, and nothing it fetches is run: the answer is audio, which is
played.

**What it sends.**

- To a Claude model, through your Claude Code session: when a turn ends, the
  text of the reply (its first 12,000 characters), to get the spoken summary
  back. A short reply with no code in it is spoken as it is and is not sent.
  Once per session, and only while several sessions are speaking: your first
  prompt of the session and the reply (2,000 characters of each), to get a
  few words that name the session.
- To ElevenLabs: the summary text, the voice ID, the model name and your API
  key. With the system voice chosen, nothing is sent to ElevenLabs.

**What it reads.** The finished reply of each turn in the main conversation,
the text of a question Claude asks you in a dialog, the first prompt you send
in a session, the session's ID and folder name, and its own settings. It reads
no files and no environment variables.

**What it writes.** No files. Its own store holds whether it is on, whether
it asks first, the provider, the voice, and the key pasted into its dialog. For taking turns it
also holds the ID of the session that spoke last, with the time, and the ID of
each session whose turn is running, with the time it started.

**What it runs.** No commands, processes or tools. Speech is played by the
system's own audio player and synthesizer. It adds two slash commands,
`/voice-summary` and `/speak`.

**What its hooks do.**

- When a turn completes, it reads the reply, after the turn has ended, and
  speaks its summary, or, asking first, opens a dialog that offers to. It
  does not change the reply or the turn.
- When Claude asks you a question in a dialog (the `AskUserQuestion` tool
  call), it reads the question's text and speaks it. It does not change the
  call, its options or your answer, and it looks at no other tool call.
- When a prompt is submitted, it stops a summary that is still being spoken
  and notes that the session is working. It keeps the session's first prompt
  in memory to name the session from, and does not change the prompt.
- When `/voice-summary` runs, it changes the settings above.
- When `/speak` runs, it speaks the summary of the last reply. After a
  restart it reads the newest reply from the conversation (its last 30
  messages) to find it.
- It draws its key dialog.

## Install

At the prompt of a terminal session:

```
/plugin install voice-summary --marketplace crlngn/voice-summary
```

From a shell:

```
claude plugin install voice-summary --marketplace crlngn/voice-summary
```

In the desktop app, where `/plugin` does not run: click + next to the prompt
box, then Plugins, Add marketplace with `crlngn/voice-summary`, then Add
plugin.
