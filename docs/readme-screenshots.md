# README screenshots (test/readme-shots.mjs)

> This is a topic file that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now; what
> follows is the background and the measurement records, kept as they were written at the time, with the dates of that
day.

## Conclusions

- README.md is in English (what GitHub shows by default), README.zh.md is in Chinese; there is one set of screenshots each
  for Chinese and English (`docs/screenshots/en-*.jpg` / those without en-).
- Every film must be legal to redistribute: Blender's open movies (CC BY), old public-domain / CC0 films on archive.org;
  the music is The Open Goldberg Variations (CC0), and the album art is Haussmann's portrait of Bach (public domain) —
  the album cover in that archive.org item was uploaded by someone else and its licence is unclear, so it is not used.
  A fake Telegram layer, no real account touched; archive.org's API and downloads are intercepted and answered in the
  script.
- Cutting clips: video and audio must start at the same point (if the audio starts later, the playback engine cannot get
  going); do not cut an MP4 from the middle with `-c copy` (edit list), re-encode it.

- The history screenshot: three entries played a few days earlier (钢之泪 (Tears of Steel), 将军号 (The General), 大雄兔 (Big
  Buck Bunny)) are written in at the start, and Sintel, Sita and Aria, which are really played afterwards, come before
  them. The fake `TG.videos` must return copies: after the app has played a video sent as a file it writes the duration
  back to the card object, and since the clips are one minute long, Sintel became 1:07 in the history.

**README screenshots** (`test/readme-shots.mjs`, 8 each in Chinese and English; music and history were added from 1.2.2,
film details from 1.6.0): Blender films and archive.org cards mixed in the grid; Sintel is a one-minute cut of the officially
released `Sintel.2010.1080p.mkv` (H.264 + AC-3 5.1 + 10 embedded SRTs), plus the official external Chinese subtitles
`sintel_chs.srt` (GBK); the subtitle menu; for the web link screenshot, archive.org's API and download are intercepted and
redirected to a locally cut Sita 1080p.
- **Film details (2026-12-31)**: the one screenshot that asks the real Wikipedia and Wikidata, for The General (1926): its
  poster is public domain in the US, the text is CC BY-SA 4.0 and credited in the README. The film is marked as
  half-watched, so the page shows all its buttons. When Wikipedia answers 429, wait a while and retake.
- **The pitfall in cutting clips**: `ffmpeg -ss 104 -i … -c:v copy -c:a aac` — the video starts from the keyframe before
  104 seconds (98.958) and the audio starts at 104 seconds, so the first 5 seconds have no sound. MSE's `buffered` is the
  intersection of audio and video, so it starts at 5.02 seconds and the playhead stays at 0 and never moves (「正在打开…」,
  "Opening…" + 「已暂停」, "Paused").
  The audio has to be converted separately from the same keyframe (how to do it is at the top of the script). **The player
  does not skip a gap at the start**: a file whose audio really starts a few seconds late would get stuck like this on
  the TV too — not seen in a real film yet, so not changed.
- The offset of the external Chinese subtitles was measured from the embedded English subtitles and the time difference to
  its first two lines (98.958 seconds for both), so no frame-by-frame alignment is needed.
- In the menu, Dutch and Polish used to show as 「字幕 6」 and 「字幕 7」 ("Subtitles 6", "Subtitles 7"; the LANG table had
  no dut / pol); they were added.
- **The menu screenshot (2026-12-27, retaken for 1.4.0)**: the cursor is moved to the 「画面」 ("Picture size") row before the
  shot, so the menu scrolls back to the very top and playback speed, picture size and the subtitles below can be seen; the
  subtitle file from the group is further down and does not show (it is the one playing in the Chinese 03-player).
  Retaking it turned up two things: the fake Telegram layer in the screenshot script lacked the later-added
  `TG.onBroken`, so it errored on startup and no film played (added, and `protectedMsg` too); the menu was drawn before
  it was shown, so when the ticked row is further down it did not scroll up and the cursor was off screen when it opened
  (openMenu in app.js was changed). Only the two 04-menu images were committed: in the others, all that changed when
  retaken was the made-up dates on the cards.
- At launch the focus rests on the "watched" card (钢之泪 (Tears of Steel), the middle of the second row), not the first
  one: key presses in the screenshot script have to be counted from there.
