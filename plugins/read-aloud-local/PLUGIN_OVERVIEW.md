## What you get

A speaker button appears on every message's action row. Press it and the
plugin prepares speech in chunks. Interrupted chunks are retried and only complete chunks reach the player.

The player that appears holds pause, stop, a ten-second skip in each
direction, and a speed control from 0.75x to 2x. Speed is remembered per
browser, so the rate you like is still there next time. Speeding up does not
raise the pitch of the voice.

Stop means stop: it cancels the synthesis stream in flight instead of leaving
the rest to be generated and thrown away. Playback also ends on its own when
you switch to another thread or send a new prompt, so a message never follows
you somewhere else.

## How it works

Markdown is written to be read, not heard, so the text is flattened before it
is spoken. Fenced code is named by language and length — "(python code block,
12 lines)" — instead of hundreds of characters of syntax, and can be read
verbatim or skipped instead. Table rows are linearized with every cell paired
to its column header, because position is what tells a reader which value
belongs to which column and a listener cannot see position. Links keep their
label and drop their target. Bare URLs come out entirely, since a voice reads
them one character at a time. Headings gain a full stop so the voice lands
before the next sentence.

Set the voice to `macOS-Milena` for local Russian speech on a Mac with the Milena system voice and Homebrew FFmpeg installed. The local voice works offline. Remote voices depend on the Edge service accepting the client. This fork includes the 0.1.6 playback changes and keeps its previous remote authentication implementation.

The source is at [github.com/csells/bb-plugins](https://github.com/csells/bb-plugins).
