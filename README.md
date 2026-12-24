# voice-summary

A Claude Code mod that speaks a brief summary of each reply aloud. When a turn
ends, the reply is condensed to one or two spoken sentences and read with an
ElevenLabs voice, or with the system voice (`say` on macOS).

## Use

| Command | What it does |
| --- | --- |
| `/voice-summary` | Toggles spoken summaries on or off |
| `/voice-summary on` / `off` | Turns them on or off |
| `/voice-summary test` | Speaks a test line |
| `/voice-summary voice <id>` | Sets the voice for the current provider |
| `/voice-summary provider <elevenlabs\|system>` | Chooses who speaks |

Sending a new prompt cuts off a summary that is still being spoken.

## Setup

ElevenLabs needs an API key: set it in the mod's options, or export
`ELEVENLABS_API_KEY` where Claude Code starts. The voice ID and the speech
model are options too.

With no key, or when ElevenLabs cannot speak, a toast says why and the summary
is read with the system voice instead.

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
