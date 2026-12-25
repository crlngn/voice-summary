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

## What it runs, sends and stores

- **To a Claude model:** when a turn ends, the text of the reply (its first
  12,000 characters) is sent through your Claude Code session to a small
  Claude model, which writes the spoken summary. A short reply with no code in
  it is spoken as it is and is not sent.
- **To ElevenLabs:** the summary text, your voice ID, the model name and your
  API key are sent to `api.elevenlabs.io` over HTTPS, and the audio that comes
  back is played. This is the only outside host the mod contacts. With the
  system voice chosen, nothing is sent to ElevenLabs.
- **Your API key:** read from the mod's options, from the `.env.local` file
  the mod's dialog writes in its data folder, or from the
  `ELEVENLABS_API_KEY` environment variable. It is sent only to ElevenLabs. It
  is not logged, shown in a toast or added to the conversation.
- **On your computer:** the mod keeps whether it is on, the provider and the
  voice in its own store, and writes the `.env.local` file above. It reads and
  writes no other files and runs no other programs. Speech is played by the
  system's own audio player and synthesizer.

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
