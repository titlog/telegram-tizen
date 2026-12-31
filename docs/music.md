# Music (music.js / flac.js)

> This is a topic document that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now;
> below them are the background and measurements.

## Conclusions

- Comes from issue #3 ("Telegram Music", 2026-10-25). Made as a part of this app, not as a separate one: sign-in and the
  source list are shared.
- **Mixed together**: Telegram's "Music" filter (`inputMessagesFilterMusic`, audio files with title / performer
  attributes, voice messages not included) is the third stream merged in `TG.videos`; channels with only songs also get
  into the source list (`videoCount` asks about music when there are neither videos nor videos sent as files); search
  covers it too.
- **How it plays: the whole song is downloaded, made into a `blob:` and given to `<audio>`**. The TV's own player can
  play and seek MP3 / M4A / Opus / WAV from a blob; giving `video.src` MP4 from the web is unreliable (see
  [web-links.md](web-links.md)), so it doesn't "give the address directly". While one song plays the next one is
  downloaded, and at most 3 songs are kept in memory.
- **The TV can't decode FLAC**, on any path (table below). FLAC in music is decoded by our own `flac.js`: decoded to
  16-bit PCM in a background thread while downloading, joined into a WAV and then given to `<audio>`. On the TV decoding
  runs at about 21 times real time: 3 minutes of CD quality (18MB) needs another 6.6 seconds after the download
  finishes, 10 seconds from key press to sound; the following songs are downloaded and decoded ahead.
- A FLAC track in a video (MKV / MP4) is treated as unplayable on the TV (`audioOk` in player.js), otherwise it would be
  stuck at 「正在打开」 ("Opening…") forever.
- UI: the card is the square album cover (the thumbnail Telegram gives) on a background of the same image shrunk and
  stretched; the music screen has the cover on the left and on the right the title, the performer, which group it comes
  from, and the next song; OK pauses, ←→ 10 seconds, ↑↓ (previous / next track on the remote) change songs, Back returns
  to the list and **keeps playing** (the card is marked 「♪ 正在放」 ("♪ Playing"), and clicking it goes back to the screen
  without restarting), the stop key stops. A video playing stops the song; switching to another app pauses it.
- When it won't start and gives no error either (FLAC used to be like this), 12 seconds without moving counts as
  unplayable, and the next song plays 3 seconds later; after 5 unplayable songs in a row it stops.
- **Some TVs' `<audio>` refuses even MP3 / M4A** (diagnostic logs of November: on Tizen 10 every song gave
  `DECODER_ERROR_NOT_SUPPORTED`, MP3 on Tizen 6.0 and M4A on Tizen 5.5 gave `Format error`; the reference TV, Tizen 9,
  can play them). When `<audio>` reports error 4 it switches to Web Audio: WAV is read as PCM (`pcmPlayer`; what FLAC
  was decoded into, and **real .wav files too**; only those where 16-bit PCM can't be read go through decodeAudioData —
  on 12-18, on the Tizen 5.5 of 96BY-Q3Z7, a 55MB WAV through decodeAudioData took 60 seconds to decode, 2026-12-20),
  **MP3 is cut into 20-second segments decoded while playing (`segPlayer`, any length, issue #11, 2026-12-29)**, others
  (M4A) are decoded whole into an AudioBuffer with `decodeAudioData` (`bufPlayer`); above 8 minutes they are not decoded
  (memory), which is explained and not treated as an incident. Decoding whole works on Tizen 6.0, at about 11 times
  playback speed (log of 12-24); in the log success is 「改用 Web Audio 放起来了」 ("switched to Web Audio, playing") and
  failure is 「Web Audio 也放不了」 ("Web Audio can't play it either"). See "`<audio>` refuses MP3 / M4A".
- **The TV can't decode ALAC (Apple Lossless) m4a** (diagnostic log of 2026-10-27: one of a series of 40 songs, 68MB, 5
  and a half minutes, `<audio>` only reported `DEMUXER_ERROR_NO_SUPPORTED_STREAMS`, which was the raw text on the
  screen, and it was also sent up as an incident). While downloading, the app looks at the audio track in the moov
  (`m4aProblem`, with mp4.js's `parseMoov`), and if it can't be decoded says 「Apple 无损（ALAC）音频电视解不了」 ("The TV can't
  decode Apple Lossless (ALAC) audio") and plays the next song 3 seconds later, not treated as an incident; when moov is
  at the start it is known as soon as the first two chunks (1MB) arrive, without downloading everything, and when it is
  at the end only once the download is finished. To play it we would have to decode it ourselves as with FLAC (there are
  open-source ALAC decoders); not done yet.
- **Not done yet**: background playback after leaving the app (Tizen web apps stop when they go to the background);
  shuffle / repeat one; lyrics.

## How the TV plays audio files (2026-10-26, `deploy.sh --music`, reference TV Tizen 9)

The test files are on this computer (`test/media/music/`, served by `test/serve.mjs`), and the TV fetches them over the
local network.

| | `<audio>` + blob | `<audio>` + http address | Seek to the middle |
|---|---|---|---|
| MP3 | ✓ (sound 0.5 s after the download finishes) | ✓ | ✓ |
| M4A (AAC) | ✓ | ✓ | ✓ |
| Opus (OGG) | ✓ | ✓ | ✓ |
| WAV | ✓ | ✓ | ✓ |
| FLAC | ✗ no error, the playhead doesn't move | ✗ | — |
| FLAC packed into MP4 | ✗ | ✗ | — |

`canPlayType` says probably for FLAC. Compared again with MSE (a whole fragmented MP4 appended at once):

| MSE | Result |
|---|---|
| AAC, audio only | ✓ readyState 4 |
| AAC + 640x360 black picture | ✓ |
| FLAC, audio only | ✗ all data went in (0–40 s), readyState stops at 1 |
| FLAC + 640x360 black picture | ✗ the same |

`isTypeSupported('audio/mp4; codecs="flac"')` is true. So the problem isn't "audio only"; this TV simply doesn't decode
FLAC. (The first time, the video added was a 64x64 black picture, and even the AAC comparison failed, with the
MediaSource closed — the hardware decoder doesn't take a picture that small.)

## flac.js

Written from RFC 9639: frame headers, CONSTANT / VERBATIM / FIXED / LPC subframes, Rice / Rice2 residuals (including
escape), wasted bits, the three kinds of channel decorrelation. Above 16 bits it shifts right to 16 (the same as ffmpeg
decoding to s16, no dither), below it shifts left; sample rate and channel count stay as they are. CRC and MD5 are not
checked. LPC accumulates in floating point (a coefficient times a sample is at most 2^40, 32 orders added up stay below
2^46, which is exact within 2^53), then divides by 2^shift and rounds down. When there aren't enough bytes it starts
again from the frame header; when a frame header is wrong it looks for the next 0xFFF8 / 0xFFF9. If STREAMINFO gives a
maximum frame size it collects that much before decoding, otherwise it collects 1MB.

The background thread's script is the source of the `core` function plus a few lines for sending and receiving messages,
started from a `blob:` address (on the TV the page is `file://`), so `core` can't refer to anything outside it.

`test/check-flac.mjs` generates 13 kinds with ffmpeg (compression levels 0 / 5 / 12, 24-bit, mono, the three kinds of
channel decorrelation, fixed prediction only, frame size 1152, 6 channels, very low volume), and the decoded PCM is byte
for byte the same as ffmpeg's; 100–200 times real time on the desktop.

## Self-test

`zsh tools/deploy.sh --music` (first start `RATE=0 LAT=0 node test/serve.mjs`): a series of fake songs (MP3, 3-minute
FLAC, M4A), with the data fetched from this computer, TG.source / thumb switched to HTTP for them, going through the
real music screen: the MP3 plays → ↓ FLAC → seek → ↓ M4A → ↑ back to FLAC → back to the list while it keeps playing →
playing an ALAC m4a (`test/media/music/t_alac.m4a`: `ffmpeg -i src.wav -c:a alac t_alac.m4a`) should say the TV can't
decode it. On 10-26 all 7 steps passed on the TV (MP3 2.5 seconds, FLAC 10.2 seconds, M4A 1.8 seconds, back to the
already decoded FLAC 0.9 seconds); the ALAC step was added on 10-27, and all 8 steps passed. The format probe (the two
tables above) is commented out in selftest.js; enable it to measure again.

Desktop: `ONLY=music node test/ui-emu.mjs` (a fake music channel, with the formats in test/media/music/).

## A 50 MB WAV gives Format error (diagnostic log of 2026-10-28, not told apart yet)

A Tizen 6.0 TV: a FLAC decoded into a 50.0 MB WAV (by its size 48kHz stereo 16-bit, the source probably 24-bit),
`audio error 4 MEDIA_ELEMENT_ERROR: Format error`. The WAV header is fine. The only TVs that had played a WAV
successfully were the reference TV and one with Chromium 55, both under 16 MB. "This generation of TV doesn't take WAV"
and "the blob is too big" can't be told apart. Now the `audio error` line includes the blob's type and `canPlayType`'s
answer; an empty string means it doesn't take WAV, `maybe` with an error points more to size. The fallback (playing
through Web Audio when refused) is to be done once this is told apart.

**⟶ 2026-11-14 looks like size**: on a Tizen 6.0 TV in Vietnam three FLACs in a row decoded into WAVs of 42.0 / 50.4 /
51.7 MB all gave `Format error（audio/wav canPlayType=maybe）` — `maybe` with an error, which by the criterion above
points more to a blob that is too big than to this generation of TV not taking WAV. The fallback (Web Audio when
refused, or cutting it into smaller pieces) is not done yet.

**⟶ 2026-11-14 fallback done (1.2.8)**: when `<audio>` errors on the WAV a FLAC was decoded into, the 16-bit PCM is read
out of the downloaded blob and played by ourselves with Web Audio (`pcmPlayer` in `music.js`): the PCM stays that one
Int16Array, and each time only the next 5 seconds become an AudioBuffer, laid end to end on the AudioContext's timeline
(gapless, scheduled 7.5 seconds ahead); pause = `suspend`, seek = stop and schedule again from there, time = start +
`currentTime` elapsed. Log `改用 Web Audio 放：…` ("switched to Web Audio: …"). Neither the reference TV nor the desktop
refuses WAV, so `Music.test.rejectWav` pretends to refuse: in `deploy.sh --music` the 3-minute FLAC goes through sound,
pause, resume and seek, and `test/ui-emu.mjs` (ONLY=music) goes through it on the desktop too. Whether it works when
that TV in Vietnam really refuses, its next log will tell.

## Segmented MP3 decoding (issue #11, 2026-12-29, 1.5.0)

- Symptom: the `<audio>` of HXXC-8BCE (Tizen 6.0, India) refuses MP3; decoding a 99-minute, 11 MB lecture whole takes 2
  GB, the 8-minute limit stops it, and a whole series was skipped. On a TV of the same generation decoding whole works
  but is slow: 5.7 seconds for a 61-second song and 32.5 seconds for a 358-second one before there was sound.
- Method: `parseMp3` walks through the frame headers once and records each frame's position (99 minutes is 250,000
  frames, within some tens of milliseconds on the desktop); `segPlayer` cuts out one segment after another for
  `decodeAudioData`, the first 6 seconds, then 20 seconds each, keeps 30 seconds in hand, laid end to end on the
  AudioContext. Seek = decode again from that frame. Only a few segments are in memory.
- Seams: each segment carries a few extra frames before it (the bit reservoir reaches back at most 511 bytes, the filter
  needs one more frame) and two extra frames after it, trimmed off after decoding. When the sample rate changes,
  decoding starts at a multiple of 49 frames (44100 → 48000), otherwise the two segments' conversion differs by less
  than one sample and there is a click at the seam. `test/check-mp3.mjs` compares it sample by sample with decoding
  whole; the difference is within 0.0001.
- A first frame that is Xing / Info / VBRI is thrown away (if kept, the decoder trims the start and end by it). When the
  frame headers can't be recognised or the first segment can't be decoded, it still decodes whole (within 8 minutes).
- Log: `改用 Web Audio 放起来了：MP3 分段解，247752 帧 24000Hz，认帧 …ms，第一段 …ms` ("switched to Web Audio, playing: segmented MP3
  decoding, 247752 frames 24000Hz, recognising frames …ms, first segment …ms"); when decoding doesn't keep up with
  playback it logs `MP3 分段：解得慢了，断了 …ms` ("MP3 segments: decoding too slow, broke off for …ms").
- On the TV (12-29 `deploy.sh --music`, reference TV Tizen 9, all 17 steps passed): for a 40-second MP3 recognising the
  frames 54ms, first segment 138ms, pause and seek both right. Really long songs, the speed on Tizen 6.0 and how the
  seams sound are not verified yet; waiting for HXXC-8BCE's log.
- M4A not done: the AAC frames would have to be taken out using the moov and wrapped as ADTS; to be done when someone
  reports it.

## `<audio>` refuses MP3 / M4A (diagnostic logs of 2026-11, fallback done 11-25)

- Symptom: on two Tizen 10 TVs every MP3 (4–10 MB, 3–5 minutes) gave
  `audio error 4 DECODER_ERROR_NOT_SUPPORTED（audio/mpeg canPlayType=probably）`, M4A the same error
  (`audio/mp4 canPlayType=maybe`); on a Tizen 6.0 the MP3 and on a Tizen 5.5 the M4A gave
  `MEDIA_ELEMENT_ERROR: Format error`. It is reported within the second when the download finishes and the blob is made,
  and has nothing to do with having played videos (on one TV playing a song was the first thing done after signing in).
  Played the same way, MP3 / M4A / Opus / WAV all work on the reference TV (Tizen 9) (table above). These TVs have no
  problem with videos — a video's sound goes through MSE (AAC is decoded), not through `<audio>`'s own path. Why
  `<audio>` refuses them was not found.
- Fallback: when `<audio>` reports error 4 (refuses this file) and the downloaded blob is still there, it switches to
  Web Audio. `decodeAudioData` is the browser's own software decoder (not going through the TV's player); it decodes the
  whole song into a 32-bit float AudioBuffer, played by one AudioBufferSourceNode (`bufPlayer`: pause = `suspend`, seek
  = stop and play again from there). Decoded, a minute of 44.1kHz stereo is 21 MB, and while decoding the engine needs
  one or two more copies, so **anything above 8 minutes is not decoded** (`DECODE_MAX_SEC`); the screen says
  「改用软件解码只能放 8 分钟以内的」 ("decoding it in software only works for tracks up to 8 minutes"), not treated as an incident;
  when Telegram gives no duration it is estimated at 128kbps. The WAV path (the big WAV from FLAC) still reads PCM and
  plays it piece by piece with `pcmPlayer`.
- Log: on success one line `<audio> 不收这首 MP3（audio error 4 …），改用 Web Audio 放起来了：decodeAudioData 1234ms，2 声道 48000Hz，解出来
  92 MB， 252 秒（9.6MB）` ("<audio> refuses this MP3 (…), switched to Web Audio, playing: decodeAudioData 1234ms, 2
  channels 48000Hz, decoded to 92 MB, 252 seconds (9.6MB)"); on failure one line
  `… Web Audio 也放不了（…ms，…MB）：EncodingError …` ("… Web Audio can't play it either (…): …"), with the original sentence
  plus 「Web Audio 也放不了」 on the screen, and sent up as an incident — the next one will tell whether these TVs'
  `decodeAudioData` can decode MP3 / AAC, and how long it takes.
- While at it: when `<audio>` refuses, first comes the error event and then `play()`'s `NotSupportedError`; before, both
  reported "can't play", each song was counted twice, and "stop after 5 unplayable songs in a row" counted double (it
  stopped after two and a half songs). Now that moment is handled by the error event. When switching to Web Audio,
  `token` moves on, so late callbacks from `<audio>` don't match and can't take the song that is now playing for
  unplayable and skip it (1.2.8's WAV fallback had this hidden risk: if `play()`'s rejection came after the error, it
  jumped to the next song 3 seconds later).
- Self-test: `Music.test.reject(["mp3", "m4a"])` makes `<audio>` pretend to refuse (the earlier `rejectWav` was merged
  into it, `"wav"` being the kind FLAC is decoded into). `deploy.sh --music` has four more steps: MP3 and M4A play
  decoded through Web Audio, the MP3 pauses, resumes and seeks, an MP3 marked as 99 minutes plays, and a 20-minute M4A
  says it is too long; `ONLY=music node test/ui-emu.mjs` goes through an MP3 and an M4A on the desktop. This step also
  measures whether the reference TV's (Tizen 9) `decodeAudioData` can decode them.
