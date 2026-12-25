# voice-summary

A Claude Code mod that speaks a brief summary of each reply aloud. When a turn
ends, the reply is condensed to one or two spoken sentences and read with an
ElevenLabs voice, or with the system voice (`say` on macOS).

## Use

| Command | What it does |
| --- | --- |
| `/voice-summary` | Toggles spoken summaries on or off |
| `/voice-summary on` / `off` | Turns them on or off |
| `/voice-summary test [phrase]` | Speaks a test line, or the phrase you give |
| `/voice-summary key` | Opens the dialog that saves the ElevenLabs API key |
| `/voice-summary voice <id> [phrase]` | Sets the voice for the current provider and speaks a sample, or the phrase you give |
| `/voice-summary provider <elevenlabs\|system>` | Chooses who speaks |

Sending a new prompt cuts off a summary that is still being spoken.

## Setup

ElevenLabs needs an API key. With none, the mod asks for it in a dialog the
first time it would speak, and when summaries are turned on;
`/voice-summary key` opens the dialog at any time. The key you paste is saved
to `.env.local` in the mod's data folder on your computer (a toast names the
path). It is not sent as a prompt and does not enter the conversation.

The dialog also has an optional voice ID field: paste an ID from your
ElevenLabs voice library to use that voice. `/voice-summary voice <id>` changes
it later and speaks a sample.

The key is looked for in this order: the mod's options, that `.env.local`,
then the `ELEVENLABS_API_KEY` environment variable. The voice ID and the
speech model are options too.

With no key, or when ElevenLabs cannot speak, the summary is read with the
system voice instead.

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
