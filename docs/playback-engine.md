# The playback engine (player.js / mp4.js / mkv.js) and mtcute

> This is a topic document that [CLAUDE.md](../CLAUDE.md) points to. "Conclusions" at the top is what holds now; below it are the background and the measurement records, kept as they were at the time, with the dates of those days.

## Conclusions

- **mtcute runs in a background thread**: on the main thread, its decryption and verification froze the picture for 300–850ms every second or two. The background thread is started from a `blob:` URL, with the credentials prepended to the script.
- **mtcute pitfalls**: handing it wasm bytes makes it blow up; first `await WebAssembly.compile()`, then hand over the result. Downloads have no backpressure; the backpressure is done in the `throttle` hook. The start offset is aligned to 512KB (at most 512KB per request, and a request can't cross a 1MB boundary). Don't use `limit` together with `offset`.
- **Connection invalidated**: when the TV has kept the app in the background for more than a minute, the background thread gets no heartbeat and invalidates the connection (`Worker connection expired`). When tg.js runs into this it reconnects on the same background thread and retries once; it doesn't reconnect while the page is unloading.
- **Our own MP4 / MKV parsing** (mp4box is too slow for long films): sample tables stored in TypedArrays, binary search for keyframes, moof / mdat assembled ourselves. For a 2.6GB long film, startup takes 5.8 seconds and a seek to an unbuffered place 0.64 seconds.
- **Backpressure by seconds**, not by bytes. When audio and video are far apart in the file (4K films), **read in two lanes**; an assembled segment only goes into the SourceBuffer once it is within 90 seconds of the playhead (the TV's audio SourceBuffer is only ~8MB).
- **Samsung's MSE does not cross gaps**: the start point must fall where both audio and video exist. When jumping into an MKV from a Cue, the first audio frame often comes a few to over a hundred milliseconds later than the video keyframe (mkvmerge); `alignStart` moves the start point to the later of the two; right after opening, `watchFirstFrame` also jumps over the gap at the start; during playback `monitor` jumps.
- **Seeking**: the leading frames of an open GOP must be dropped, and the keyframe's duration stretched to the next frame to be shown; **clear the old buffer first, and move the playhead only when clearing is done**.
- **H.264 taller than 1088 can't be decoded on Tizen 5.5 / 6.0** (portrait video such as 720x1280, `code=3` before the first picture): it can't be played; we say clearly that this is the reason and don't treat it as an incident
  (if this TV has ever played something this tall, this isn't taken as the reason). Tizen 9 can play it. See "2026-10-27" below.
- H.264 with a level written too low gets it raised to a sufficient one (`Mp4.fixAvcLevel`); at first we thought this was the reason for the 576x1280 `code=3`; **it wasn't** — it was the item above, see "2026-10-27".
- When the profile in the avcC header is written as 0 (`avc1.000004`), it is corrected from the SPS (`Mp4.fixAvcProfile`); otherwise `isTypeSupported` doesn't accept it and nothing is even tried.
- **`ended` may not arrive when an MKV reaches its end** (the last video frame ends earlier than the audio): once everything is fetched, less than a second is left and playback has been stuck for 1.5 seconds, it counts as finished; otherwise "Up next" (「下一集」) never comes.
- **The TV can't decode FLAC audio tracks** (`isTypeSupported` says it can, but it doesn't): `audioOk` treats them as unplayable, switches to another audio track if there is one, and plays without sound if not (see [music.md](music.md)). DTS, TrueHD and ALAC can't be decoded either.
- With MP4s cut from the middle with `-c copy` (an edit list covering several seconds of preroll, audio starting at a negative time), the engine shows no picture — not fixed yet.
- **MPEG-TS labelled video/mp4** (`0x47` at the start, one packet every 188 / 192 bytes): we say it is MPEG-TS and don't treat it as an incident; playing it would need TS → fMP4 remuxing, not done. See "2026-11-25".
- **The download stopped and reopening gets no bytes either**: no more endless reopening; `stalled` escalates step by step: reopen → fetch the message again (new file reference) → rebuild the connection to the DC that stores the file (mtcute `recreateDc`)
  → reopen again → say 「下载停了」 ("The download stopped"). The first time, it logs which DC the file is in and which DC the main connection is in. The same applies before the first picture. After `FILE_REFERENCE_EXPIRED`, once a new reference is in hand, the first retry is immediate.
- **For a video that has stopped (after `fatal`), all timers stop** (`sess.dead`); reading a SourceBuffer's `buffered` always goes through `sbBuffered()` (reading a removed one throws).
- The QuickTime-only `fiel` / `chrm` in the video entry don't go into the init segment (`isoVideo`, like `isoAudio` for the audio entry); whether they are what makes Tizen 5.5 reject the init segment is not confirmed.
  `clap` doesn't go in either (12-09); colr stays, and the error line writes its kind (nclx / nclc).
- **mtcute's request queue has a bug** (`Deque` in `@fuman/utils` 0.0.21: cancelling a request that hasn't been sent yet corrupts the queue): in the installed package it is patched in place before bundling (`build/fix-deps.mjs`);
  tg.js gives mtcute no `abortSignal` and does the cancelling itself (`cut` / `hold`), so that path isn't reached on old installed packages either. If the client still breaks (rebuilding the DC failed, "Connection destroyed" coming one after another),
  the app reloads and continues playing on return. See "2026-12-09".
- **The AAC sample rate is taken from the ASC** (the one in the entry has only 16 bits, so 96000 turned into 30464); once AAC above 48 kHz has only played without sound, that is remembered for this TV, and from then on such files play without sound directly and nothing more is uploaded.
- **The input sample rate in the Opus dOps is written as 48000** (`isoAudio` for MP4, `opusEntry` for MKV): Chromium's MP4 parser requires it to be the same as the sample rate in the entry;
  if not, it rejects the whole segment with "Opus AudioSampleEntry sample rate mismatches …" (the message wrongly says channel count). See "2026-12-20".
- **First-picture detection**: being paused with the start frame in hand also counts as first picture (pause was pressed before the first picture); playing from the beginning with moov at the start also jumps the gap at the start (before, it only jumped if the buffer had been cleared).
- **A decode error during playback, right after a freeze / a return from the background**: taken as the TV having reclaimed the decoding pipeline; reopen once, unchanged, at the place of the error (cause `stale`, once per five minutes).
  Frozen, reopened unchanged, and then another error after a freeze: report the error as usual, don't switch to playing without sound.
- **Waiting for a seek doesn't count as a stall** (before, the tick right after a seek recorded the one or two seconds spent waiting for the seek as 「卡了」 ("stalled"), and two of those brought up the slow-network hint).
- **Telegram says wait** (a download hits FLOOD_WAIT / FLOOD_PREMIUM_WAIT, visible in the probe of step 1): wait it out, then continue downloading; no escalation, no giving up, at most 5 minutes per video.
  **A new file reference that also expires immediately**, 3 times in a row: say that Telegram doesn't allow the download and stop trying (treated as an incident).

### Results of the feasibility spike (measured on the device 2026-10-01; the reference TV is the same one as for bilibili / Douyin)

**The whole chain works**: QR sign-in → global search → playing while downloading → seeking, all of it running on the TV.

| Item | Result |
|---|---|
| Environment | `isSecureContext=true`, `crypto.subtle` present, WebAssembly SIMD present, IndexedDB present |
| MSE `isTypeSupported` | avc1, hvc1 (Main / Main10), av01, mp4a, **ac-3, ec-3**, opus, flac all pass (desktop Chrome, by contrast, doesn't support ac-3/ec-3) |
| Connecting to Telegram (WebSocket, `wss://*.web.telegram.org/apiws`) | 226–384ms |
| QR sign-in | Code shown in 0.6 seconds, a new code every 30 seconds; sign-in done 4 seconds after scanning |
| **The session survives a reinstall** | Yes (mtcute stores it in IndexedDB by default; after the second install it said 「会话还在」 ("session still there") straight away) |
| `searchGlobal` | ~200ms |
| **Download speed (non-Premium)** | Sustained 1.7–2.3 MB/s; with the file in another DC (account DC1, file DC5) the first chunk took 6.4 seconds the first time (exporting the authorization + connecting), 1.9 seconds afterwards; starting in the middle of a file, the first chunk takes 0.4–0.9 seconds |
| Sample film | 《末代皇帝》 (The Last Emperor), 219-minute MP4, 2.6GB, `avc1.640028` 1920×680 + `mp4a.40.2` 48kHz stereo, `supports_streaming`, average ~0.2 MB/s — the download speed is ten times the bitrate |
| Startup | 9.5 seconds (first chunk 0.7 + 6MB moov download ~3 + **mp4box parsing the moov 4.15 seconds**) |
| Seek (after the fix) | 1.1 seconds from issuing it to the picture moving; **but on the first seek `mp4box.seek` blocked the main thread for 9.5 seconds**, 87ms the second time |

#### Pitfalls

- **mtcute 0.32.3 blows up when given wasm bytes**: `loadWasmBinary` goes through `WebAssembly.instantiate(bytes)` and gets back `{module, instance}`,
  `initSync` uses that as an Instance and throws "WebAssembly.Module(): Argument 0 must be a buffer source". First `await WebAssembly.compile()`,
  then hand it the Module (it can't be compiled synchronously: Chromium's main thread doesn't allow synchronous compilation of modules over 4KB). Caught by the desktop smoke test.
- **mtcute's downloads have no backpressure**: the download workers of `downloadAsIterable` take the next chunk as soon as one is done, whether or not the consumer has read it, so pausing the reads means piling the whole file
  up in memory. It leaves a `throttle` hook (awaited before each chunk request), and that is where the backpressure is done. Using the `limit` parameter together with `offset` is wrong (when counting chunks it
  takes limit as the end point); pass only `offset` + `fileSize` and abort when there is enough.
- **The start offset is aligned to 512KB**: Telegram gives at most 512KB at a time, and a single request can't cross a 1MB boundary.
- **mp4box seeks leave audio and video misaligned**: `seek(t, true)` moves the video back to a keyframe, but the audio lands at t (every audio sample is a keyframe), so the two tracks start several seconds apart,
  `video.buffered` takes the intersection, and the playhead sits in the gap and never moves. Take the keyframe time returned the first time and seek once more.
- **mp4box is too slow for long films**: one JS object per sample (~930,000 for this film). Parsing the moov takes 4 seconds, the first seek 9.5 seconds, and after that every append of 512KB
  often needs 200–300ms to generate segments — all on the main thread, so the interface stutters along with it. The 2.2–2.6 second freeze at the start was probably also this. **The production version does its own MP4 parsing: sample tables
  stored as TypedArrays, binary search for keyframes, moof/mdat assembled ourselves.** On the Douyin side mp4box is fine for short videos because they have few samples.
- Backpressure by bytes (8MB in flight) over-buffers to 240 seconds when the bitrate at the start of a film is low; the production version controls it by seconds.
- `tizen package` names the package after `<name>`; 「TG 视频.wgt」 ("TG Video.wgt") contains a space, and `tizen install` fails without a single line of output. deploy.sh renames the package after building it.

### The production playback engine (measured on the TV 2026-10-01, 《末代皇帝》 (The Last Emperor), 219 minutes, 2.6GB)

| | Spike version (mp4box, mtcute on the main thread) | Production version |
|---|---|---|
| Startup | 9.5 seconds | **5.8 seconds** (first chunk 2.1, 6.4MB moov in hand 4.0, parsing 0.41) |
| Parsing the moov | 4.15 seconds | **0.41 seconds** (328,000 frames + 616,000 audio samples, all TypedArrays) |
| Seeking to an unbuffered place | main thread blocked 9.5 seconds + 1.1 seconds | **0.64–0.69 seconds** |
| ±10 seconds inside the buffer | — | **0.10–0.13 seconds** |
| Close and reopen, resume | — | 4.5 seconds (of which moov 2.4 seconds — the production version has a moov cache) |
| Long main-thread freezes | 4–9 seconds | only the 0.4–0.5 seconds of parsing the moov are left |

- **Switch to another app for more than a minute and come back, and everything Telegram is dead (`Worker connection expired`)** (10-02, on the TV, switched to Bilibili for 6 minutes): mtcute's
  main-thread side sends the background thread a heartbeat every 10 seconds, and the background thread invalidates the connection when it gets none for 60 seconds; when the TV puts the app in the background the main thread stops entirely (not one log line in those 6 minutes),
  while the background thread keeps running. The fix: `TGLib.create` returns an extra `reconnect` that opens a new connection on the same background thread (it supports several; no need to reconnect to Telegram or sign in again);
  when tg.js runs into this error it reconnects and retries once; when it happens inside a download stream it reconnects and then throws, and the player retries by itself. `test/worker-expire.mjs` reproduces it by busy-waiting the main thread for 70 seconds:
  reconnecting takes 1ms and requests afterwards are normal. **Not verified on the TV yet.**
- **mtcute must be in a background thread**: with it on the main thread, in the seconds when data arrives in bulk there was a freeze of 300–850ms every second or two. Added timing told them apart: during the freezes our own
  segment assembly (produce) took at most 11ms, and it froze just the same when the moov hadn't arrived yet and produce hadn't run a single line — it is mtcute's decryption and verification. After moving it into a Worker there wasn't
  a single freeze during downloads, and seeks went from 0.87 → 0.64 seconds as well. The Worker is started from a `blob:` URL (a `file://` page can't start one from a file), with the credentials prepended to the script;
  wasm can be compiled synchronously in the background thread (not on the main thread). The session is stored in IndexedDB, and the background thread can directly read a session stored by the main-thread version (no new QR scan was needed after the switch).
  `performance.memory` never changes on this TV (10MB) and can't be used to judge GC.
- **Open GOP seeks**: the "leading frames" after a keyframe — later in decode order, earlier in display order — reference the previous GOP, and decode wrongly when we jump there. Desktop Chrome
  (macOS hardware decoding) goes straight to `PIPELINE_ERROR_DECODE`. Two measures: drop the leading frames after a seek and stretch the keyframe's duration to the next frame to be shown (if decode times break off by more than
  two frames, MSE treats it as a discontinuity and drops everything up to the next keyframe); **clear the old buffer first, and move the playhead only when clearing is done** — the other way round, Chrome first seeks in the old buffer, where the leading frames
  are all present. A seek inside the buffer that meets a keyframe with leading frames now also goes through a refetch. Along the way we suspected that "hardware decoding doesn't accept starting with a CRA"; decoding three
  variants offline with ffmpeg + VideoToolbox all passed, so that was ruled out.
- **The video's edit list offset is merged into the signed composition offsets of trun v1**, so the first frame's display time = 0, aligned with the audio; the audio's (encoder preroll 20–50ms) is left alone.
  When ffmpeg reads negative composition offsets it shifts the whole track back by a constant, so test/check.mjs only compares relative times.
- Seek measurements must guard against "currentTime still sitting at the old place during the few dozen milliseconds of clearing the old buffer": when seeking backwards the old place is greater than the target and gets misjudged as the picture already being out (57ms was reported once).
  The criterion is that the playhead is within 5 seconds after the target.
- Keyframes come every 6 seconds on average; ±10 seconds lands on the nearest keyframe, so it may really be +15.

### Films whose audio and video are far apart in the file: read in two lanes

The layout of 《黑鹰坠落》 (Black Hawk Down), 4K HEVC (3.9GB, moov at the tail): at 1 minute the video is at 30.7MB and the audio at 2.2MB; at 10 minutes 381.5MB / 51.0MB; at 72 minutes 2031MB / 491.6MB — the further in, the further apart (2.9GB at the most). The consequences of reading sequentially in a single lane:
- resuming at 6:35 had to read through 176MB first, **60 seconds until the first picture**;
- the audio ran further and further ahead: before the video was reached, 6 minutes of audio had already piled up; **the TV's audio SourceBuffer is only ~8MB**, and once full it reported QuotaExceeded; the first version's "stop downloading when full" deadlocked outright (the video could never arrive), and a watchdog reopen ended in the same deadlock.
The fix (the "lane", 「路」, in player.js): on opening, measure the offset difference between audio and video at the same moment, at 21 points in time; above 16MB, audio and video get a lane each, each reading its own position, with backpressure computed separately. After that, resuming at the same place took **3 seconds to the first picture and downloaded only 3MB**. In addition: assembled segments are first held in memory and only go into the SourceBuffer within 90 seconds of the playhead; on QuotaExceeded only that track's lead is reduced, and the download is no longer blocked.
On the desktop, `test/skew.mjs` rearranges an ordinary test film into the same layout for testing.

### Problems on other people's TVs, from the diagnostic logs (2026-10-26)

- **A Tizen 9, 1.1.7: resuming an MKV muxed by mkvmerge gave no picture for 90 seconds, six times; every seek during playback first stalled 1–2.5 seconds and then 「跳过空档」 ("jumped the gap")**. When jumping in from a Cue,
  the first audio frame demuxed is 6–120ms later than the video keyframe (mkvmerge puts the audio frame that spans the keyframe into the previous Cluster), so a playhead placed on the keyframe falls into a gap of the intersection,
  and Samsung's MSE doesn't cross it. During playback the monitor jumps it; right after opening nobody did. Fix: once `takeMkv` has the first frame of both tracks, the start point moves to the later one (`alignStart`, log
  「音频比视频晚 Nms 开始，起点挪到 …」 ("audio starts N ms later than video, start point moved to …")); `watchFirstFrame` also jumps the gap at the start (once the intersection has gathered half a second, within 6 seconds). Resuming the local mkvmerge test film
  is exactly 6ms late; films with audio 5 seconds late (the kind I ran into when cutting the README clips) used to hang forever, and now show a picture in 0.18 seconds.
- **A Tizen 6.0, 1.1.6: a 576x1280 60fps portrait MP4, `Player error code=3` before the first picture**. The H.264 in the file says Level 1.3
  (at most 396 macroblocks per frame; this film has 2880). Our guess was that Samsung's hardware decoder allocates resources by level (confidence medium to low: this is also the first time a Tizen 6.0 plays a video in the diagnostic logs).
  Fix: when the frame size exceeds the stated level, the level_idc in avcC and SPS is changed in place to a sufficient level (`Mp4.fixAvcLevel`, calculated for 60fps), for both MP4 and MKV; log
  「H.264 级别 1.3 → 3.2」 ("H.264 level 1.3 → 3.2"). ffmpeg can decode the changed fMP4. **This guess was wrong**, see "2026-10-27" below: with the level raised far enough it is still code=3; the reason is the picture height.
- ALAC (Apple Lossless): that log comes from a build someone else modified (it has a 「播放音频」 ("play audio") that we don't have). The TV has no decoding path for ALAC (neither MSE nor WebCodecs),
  and the message was changed to 「Apple 无损（ALAC）音频电视解不了」 ("The TV can't decode Apple Lossless (ALAC) audio").
- In passing: after switching videos, the old session's `T.wait` / `T.retry` timers would still call `pumpSb` when the SourceBuffer had already been removed ("removed from the parent media source");
  `pumpSb` now first checks whether T still belongs to the current session; a download stream that meets an invalidated connection while the page is unloading no longer reconnects; one failure is reported only once (before, 「90 秒没出画面」 ("no picture for 90 seconds") was followed right away by "timeout",
  and the incident was recorded twice); when giving up at 90 seconds the log writes readyState, each track's buffer, how much was received, how long ago the last byte came, and the queue.
- **An MKV that reaches its end doesn't report 「放完了」 ("finished")** (the desktop engine test had always said 「播完=false」 ("finished=false"), nobody had looked at it): the last video frame ends a few dozen milliseconds before the audio, and after endOfStream
  playback stops on the last video frame, `ended` doesn't come, and "Up next" (「下一集」) never comes either. Whole film fetched, less than a second from the end, stuck for 1.5 seconds → counts as finished (no more buffering reports after that; seeking back resets the count).

### Problems on other people's TVs, from the diagnostic logs (2026-10-27)

- **H.264 taller than 1088 can't be decoded on Tizen 5.5 / 6.0**. The five uploads from 1.2.3 (one Tizen 5.5, two Tizen 6.0) plus the Tizen 6.0 from 10-25:
  H.264 taller than 1088 was **`code=3` before the first picture all fourteen times** (632x1280, 720x1280, 720x1166, 720x1138, 970x1280, 1242x1280, with Baseline / Main / High
  all represented), and what was not taller than 1088 **succeeded all ten times** (848x464, 480x860, 1080x1080, 1280x814, 640x352, plus an H.265 at 608x1080). What matters is the height, not the number of pixels:
  720x1166 fails, 1080x1080 succeeds. A Tizen 9 plays 720x1280 as usual. It is the same on the Douyin side for a Tizen 6.5 with portrait 1080x1920 H.264, while the same TV
  plays portrait 1088x1920 H.265 live streams — the limit is in the H.264 decoder. **The level changed on 10-26 isn't the reason**: the film with its level raised far enough ("1.3 → 3.2" in the log) still gave code=3.
  Fix: code=3 before any picture, the video track is H.264 taller than 1088, and this TV has never played anything that tall (`tg.h264tall`, only counted once playback has run 2 seconds after the first picture) — the screen says
  「这台电视解不了高度超过 1080 的 H.264 视频（这部是 720x1280）」 ("This TV can't decode H.264 video taller than 1080 pixels (this one is 720x1280)"), without the QR code for filing an issue, and not treated as an incident. The video has only one file; if it can't be played, it can't be played;
  if **the qualities Telegram additionally converts for large videos** (`messageMediaDocument.alt_documents`) include one that is a tier shorter, those TVs could play that instead — first, the 「播放」 ("play") line
  records each video's alternative qualities (「备选清晰度 720x1280 h264 12MB / …」 ("alternative qualities …")), to see whether the videos on other people's TVs have them. The reference TV's account (counted in passing in the `--legacy` step):
  in one film channel 3 out of 40 have them, for example the 1280x706 one has two tiers, 1280x704 and 856x472, each with one h264 and one av01 (plus a few without video attributes, 0x0) —
  the reading path (`m.raw.media.altDocuments`) works, and Telegram really does provide H.264 a tier shorter. Downloading it needs the raw location + `dcId` (`downloadAsIterable` accepts that).
- **`avc1.000004` won't open** (a Tizen 9): the avcC header has profile written as 0 and level as 4, `isTypeSupported` doesn't accept that string, and without trying anything it was
  "Video avc1.000004 can't be played"; in the same source `avc1.4d0004` (level written just as wrongly) plays as usual. Fix: when the profile isn't a value H.264 has, change the avcC header from the SPS
  (`Mp4.fixAvcProfile`; if the SPS is wrong too, write Main); **the SPS is not touched** — profile_idc determines whether the chroma fields follow later in the SPS. Log
  「avcC 的 profile 0 → 100」 ("avcC profile 0 → 100"). a_h264_fast.mp4 with its avcC changed to profile 0, level 4 passes test/check.mjs: read as `avc1.640004`, and ffmpeg can decode it.
- **ALAC m4a in music playback only reports DEMUXER_ERROR** (an old TV, Chromium 55): see [music.md](music.md).
- That Tizen 9 also sent one manual upload: it played two films with embedded tx3g subtitles, switched subtitles back and forth a few times and then uploaded — probably meaning to say something about the subtitles, but the log has no line on "did the subtitles appear or not",
  so there is no telling what it was.


## `CHUNK_DEMUXER_ERROR_APPEND_FAILED`: not told apart yet (diagnostic logs of 2026-10-28)

Two Tizen 9 TVs, one video each (`avc1.640028 1746x1080`, `hvc1.1.6.L123.B0 1926x1080`, both with moov at the end of the file; the odd widths, the B0 constraint byte and the 0.5-second interleaving look like Apple's encoder wrote them):
within the same second `SourceBuffer error video…`, `SourceBuffer error audio…`, `播放器出错 code=4 …` ("player error code=4 …"); right afterwards both TVs played other videos with the same codecs fine — so it isn't the decoder,
it is Chromium's MP4 parser rejecting it. The suspect is the stsd copied as is into the init segment, but timestamps with one-second resolution can't tell whether the init segment or the first segment is the bad one.
The `SourceBuffer error` line now carries "is the init segment or the segment at t=… being appended, and how many appends succeeded before" and what the stsd looks like (version, number of entries, entry types, the boxes inside).
The next log will tell them apart; if it is the stsd, reopening once before the first picture with a synthetic stsd (only avcC / hvcC and esds in it) is a ready-made discriminating experiment (`visual()` / `audio()` in mkv.js can be used).

**⟶ Told apart on 2026-11-14: it is the way the audio entry is written.** In the uploads of 11-01…13, on five TVs (Vietnam Tizen 6.0, Chile 5.5, Taiwan 6.5, Thailand 6.5, plus the two Tizen 9 from 10-28)
it was `stream parsing failed` as soon as the init segment went in, and `stsdNote` was `mp4a[wave]` / `mp4a[wave,chan]` every time: an audio entry in QuickTime style
(version 1 / 2 with 16 / 36 extra bytes, the esds wrapped inside `wave`), which is what Apple's encoder and videos recorded on phones look like. **Desktop Chromium reproduces it exactly**
(`test/media/g_qt_wave.mov`, copied as is → `CHUNK_DEMUXER_ERROR_APPEND_FAILED: RunSegmentParserLoop: stream parsing failed`).
`isoAudio()` in `mp4.js` rewrites such entries into the ISO form before writing the init segment: version 0, esds taken out of wave, QuickTime-only boxes such as `chan` dropped;
the codecs string also looks for the esds inside wave (before, not finding it meant assuming `mp4a.40.2`, which mislabels HE-AAC). Opus is fixed in the same place: when the channel count in the entry doesn't match `dOps`, `dOps` wins
(11-08, a Tizen 9: "Opus AudioSampleEntry sample rate mismatches OpusSpecificBox STREAMINFO channel count"; what it compares is really the channel count).
Entries already in ISO form and consistent are copied as is, not a byte changed. `test/check.mjs` enforces 「音频 init 段必须是 ISO 写法」 ("the audio init segment must be in ISO form"); the commands that generate the two test films are at its top;
`deploy.sh --samples` plays both on the TV (11-14, reference TV: both show a picture, 3–4 seconds).

## Problems on other people's TVs, from the diagnostic logs (2026-11-14)

- **Say clearly what the TV can't decode, and don't treat it as an incident**: no playable video track from the start (`视频格式 mp4v 放不了` ("video format mp4v can't be played"), a codec MSE says it doesn't accept, `没有视频轨` ("no video track")) and fragmented MP4
  (not supported yet) go through `knownErr`; for **10-bit / 4:2:2 / 4:4:4 H.264** (`avc1.6e…` High 10, `7a` High 4:2:2, `f4` High 4:4:4), a decode error before the first picture
  is taken as a limit of the TV — on 11-11, on a Tizen 9, `avc1.6e0032` in an MKV gave `DECODER_ERROR_NOT_SUPPORTED`; on 11-02, on a Tizen 4.0, `avc1.6e0015`
  gave code=3 (the browser's software decoding on the cover-frame side can decode it). It is recognised in `fatal()`, like "H.264 taller than 1088".
- **「不认识的文件格式」 ("unknown file format") now records the first 16 bytes** (`不认识的文件格式，开头 16 字节 52494646 …`), and the 「播放「…」」 ("play '…'") line carries the type and the extension
  (not private information): six uploads from 11-04…13 had only that one sentence, and there was no telling AVI from TS.
- **「90 秒没出画面」 ("no picture for 90 seconds") counts from when the header is in hand**: on 11-04 a Tizen 5.5 spent 219 seconds downloading an MKV header (176 of them on Cues), and it was judged a timeout the moment it arrived, without giving a single media byte a chance;
  on 11-10 another TV spent 77 seconds downloading a moov at the end of the file. How long the header itself takes to download isn't this timer's business.
- **Fragmented MP4 can be played now (1.2.8)**: when the moov contains `mvex` and the file is within 64 MB, the whole file is read in (`readRange`), and `Mp4.parseMoov(moov, whole file)` builds, from one
  `moof` / `traf` after another, a sample table exactly like that of an ordinary MP4 (tfhd defaults and base offset, tfdt, the durations / sizes / flags / composition offsets in trun, keyframes from
  sample_is_non_sync_sample; trex is used for whatever isn't written); the data is served from memory (`memSource`, still obeying throttle), and after that segment assembly, seeking and resuming don't need to distinguish.
  The case was a 4 MB clip on 11-12, on a Tizen 9 in Bangladesh. Larger files, and those whose moov isn't at the start, still say it isn't supported yet and aren't treated as an incident. `test/check.mjs` checks against ffprobe
  (`l_frag.mp4`, and `l_frag_old.mp4` with the old way of writing the base offset; the generating commands are at its top; for fragmented files without an edit list the first frame follows what the file says and isn't required to be at 0),
  and `deploy.sh --samples` plays one on the TV.
- **First-picture detection no longer requires seeing the playhead within 5 seconds after the start point (1.2.9)**: seeing the playhead 0.04 seconds past the start point is enough; before, it also had to be no more than 5 seconds past. Beyond 5 seconds it also counts if it is playing and has the current frame in hand
  (`readyState≥2`), with the log `出画面检测晚了：播放头已经在 …` ("first-picture detection was late: the playhead is already at …"). On 11-02, on a Tizen 4.0, an MKV had already played to 19 seconds and was still judged 「90 秒没出画面」 and closed
  (telegram-tizen issue #4 "closes after playing a few seconds") — the main thread was busy, this timer with its 20ms tick only ran several seconds later and missed that window. On the desktop, `test/player.html?starve=7000`
  (block the main thread for 7 seconds as soon as playback starts) reproduces it; after the change the picture is recognised at 6.9 seconds.

## Problems on other people's TVs, from the diagnostic logs (2026-11-25)

A few items picked from the uploads since 1.2.9 (1.3.0 / 1.4.0 are versions modified by others and don't count):

- **MPEG-TS posing as MP4**: all five 「不认识的文件格式」 ("unknown file format") are `47401110 0042f025 0001c100 00ff01ff` (Tizen 6.5–10, 357 MB–1.5 GB, all with the type
  `video/mp4`, and probably .mp4 as the extension too) — this is the first packet of a TS written by ffmpeg (PID 0x11, SDT). Before, we said "unknown", showed the issue QR code and uploaded it as an incident.
  Now, when the beginning doesn't look like a box, `findMoov` first checks whether it is TS (`0x47` at 0 and at 188 and 376; or 4 and 196 for M2TS), and if so says 「这个文件其实是 MPEG-TS 格式（不是真的 MP4），这个应用放不了这种格式」 ("This file is really MPEG-TS (not a real MP4), and this app can't play that format"), `knownErr`. **Playback was not done**: TS has to be converted to fMP4 to get into MSE (whether the TV's MSE accepts `video/mp2t` was not measured);
  hls.js has a remuxer in it, but it wants the HLS segment list (how long each segment is), which a single file of several hundred MB doesn't have, and if durations are guessed by splitting evenly by size, every seek is wrong — it isn't "ready to use".
  One step each in the desktop `test/player.html?f=media/t_ts_as.mp4` and in `deploy.sh --samples` (the generating command is at the top of player.html).
- **js errors after an error**: on two TVs (11-15 Tizen 9, High 10 H.264; 11-24 Tizen 10, `PIPELINE_ERROR_INITIALIZATION_FAILED` on waking from suspend) `fatal()` had already
  explained it, and then came `Failed to read the 'buffered' property from 'SourceBuffer': This SourceBuffer has been removed` @player.js:1028 — after a media element error
  the MediaSource is closed and the SourceBuffer removed; the `watchFirstFrame` timer only looked at `S !== sess`, so at second 90 it went to `api.debug()` to read `buffered` as usual, and the throw happened inside the timer:
  a failure that had been explained clearly turned into a 「js 错误」 ("js error") incident upload. Now `watchFirstFrame` and `monitor` both check `sess.dead`; `api.debug()` / `evict` read `buffered` through `sbBuffered()`
  (when it can't be read, 「摘掉了」 ("removed") is written). Desktop `player.html?fatal=1` (make the media element fail before the first picture, remove the MediaSource, wait 95 seconds): before the change this error is thrown at second 90, after the change 0 of them.
- **The download hangs and all we do is reopen**: on 11-24, on a Tizen 10 (whose downloads ran at only 0.1 MB/s to begin with), after waking from suspend, `卡了 20 秒、字节也停了 … 重开` ("stuck for 20 seconds and the bytes stopped too … reopen") 33 times, without a single byte each time,
  while at the same time the source list could still be refreshed (the main connection was answering). Later the TV suspended once more; on waking the connection was invalidated and reconnected, and only then did the bytes come back; another later 「90 秒没出画面」 had also received 0.0MB.
  Reopening = asking the same data source once more; the reconnect in `entry.js` only swaps the port, and the connections to the DCs in the background thread are still the same set — if the download connection to the DC that stores this file has hung,
  asking any number of times makes no difference. **Whether this is the reason is not confirmed**, so it was made to escalate step by step, with every step logged:
  `stalled(sess, t, why)`: counts consecutive times that 「上次重开之后一个字节都没来」 ("not a single byte has come since the last reopen") — 0: reopen as before; 1: data source `recover(1)`, fetch this message again (new file reference), then reopen;
  2: `recover(2)`, rebuild the connection to the DC that stores this file (`client.recreateDc(doc.dcId)`: mtcute itself does the same when it meets `MTPROTO_CLUSTER_INVALID`; the config is refreshed first,
  and that DC's main connection and download connections are all torn down and reconnected; if the file is in the main DC, the main connection starts over with it), then reopen; 3: reopen once more; 4: give up, and the screen says 「下载停了：N 秒一个字节都没收到，重连过也一样…」 ("The download stopped: not a single byte for N seconds, and reconnecting didn't help…"), treated as an incident (the reason isn't known yet). A step that hasn't answered in 15 seconds counts as failed, and we reopen anyway. The first time, one line is logged: `这部片子：文件在 DC4，主连接在 DC2（下载走另一组连接）` ("this video: file in DC4, main connection in DC2 (downloads use another set of connections)");
  when bytes come back it logs `字节又来了：连着 N 次重开没字节，最后一步是…` ("bytes are coming again: N reopens in a row without bytes, the last step was…") — so the next log will show which step works, and whether it always happens on a non-main DC.
  Before the first picture (`watchFirstFrame`) the same path is taken: 20 seconds without bytes and not enough gathered ahead escalates (the 90-second overall limit stays). **With 30 seconds or more already assembled ahead**, it doesn't count as 「下不来」 ("can't download")
  (the bytes stopped because there is enough — see the next item); we only reopen, and log readyState and each track's buffer. `recreateDc` goes TelegramClient → port → background thread;
  both builds of mtcute (the normal one and the old-TV one) have it, so no shell change is needed. Desktop `player.html?stall=2` (the stream is cut at the same moment as a seek to the middle, released after `recover(2)`), `stall=0` (cut for good, gives up after about 100 seconds).
  **When the file is in the main DC, step 2 doesn't rebuild (11-28, 1.2.12)**: on that Tizen 10 (1.2.11) step 2 really ran for the first time — Telegram as a whole wasn't answering at that point
  (diagnostic logs still went out over https); fetching the message again got no answer in 15 seconds, then DC2 was rebuilt, **which was the main DC**, no answer in 15 seconds; after that every request — downloads, fetching messages, the source list — immediately got
  `Connection destroyed`, and the second rebuild gave `Cannot read properties of undefined (reading 'sent')` within 7ms, until the viewer reopened the app (which connected in 634ms).
  When rebuilding the main DC, mtcute 0.32.3's `recreateDc` (`network-manager.js`) first calls `destroy()` on the old set and clears `_primaryDc`, then `config.findOption`,
  `connect`; if it fails in between, it puts **the torn-down one** back into `_primaryDc` — its `SessionConnection`s are all `_destroyed`, and `sendRpc` rejects on the spot (`Connection destroyed`).
  (If the config has expired, `findOption` needs `help.getConfig` first, and what `_call` is waiting for is precisely this rebuild, so it can also deadlock on itself.) Other DCs are only `destroy()`ed and deleted from the table,
  created anew at the next use and never put back. So `recover(2)` first asks for the main DC: if the file is in the main DC it answers `文件在主 DC2，不拆主连接（…），只重开` ("file is in main DC2, not tearing down the main connection (…), only reopening"), otherwise as before.
  `test/recover-dc.mjs` (a fake client + the real tg.js) enforces it. In the logs before this one there is not a single line of `Connection destroyed`.
- **Continuing after a pause, the picture doesn't move** (11-21, a Tizen 5.5, three times): paused for a few minutes (during which 60–75 seconds were gathered ahead and nothing more was downloaded), then play was pressed, the playhead didn't move,
  and only when the monitor did its 「重开」 ("reopen") 20 seconds later was it fine. Presumably related to being paused for a long time; not confirmed, **so only logging was added**: the playhead, readyState, each track's buffer, what is ahead and how long ago the last byte came,
  at the moment of continuing and 2 seconds later (`接着放（暂停了 N 秒）：…` ("continue (paused for N seconds): …"); pauses of up to 5 seconds that then move again aren't logged); when the monitor reopens, it states how much is still ahead, readyState, and how long since play was pressed.
  This can tell "the data is there, the decoder doesn't move" from "the buffer was cleared". In `deploy.sh --samples` one video is paused for 6 seconds and then played, and must move within 3 seconds (what is measured on the reference TV is the control).
- **`fiel` / `chrm`**: 11-14, a Tizen 5.5, a video with `avc1[avcC,fiel,chrm,pasp]` (audio entry `mp4a[wave]`, already rewritten to ISO): both SourceBuffers failed on
  the init segment, `Append: stream parsing failed. Data size=695`. Going by our init segments, this size matches the video one (the video init of the 640x360 test film is 675–693 bytes,
  the audio one ~600 after rewriting). `fiel` (field order) and `chrm` are QuickTime-only boxes that ISO doesn't have and decoding doesn't need — **medium confidence** that it is them; `isoVideo` now removes them
  (`stsdNote` writes 「去掉了 QuickTime 才有的 fiel、chrm」 ("removed the QuickTime-only fiel, chrm")), and the other child boxes stay as they are. If it fails again, the `SourceBuffer error` line says how many bytes the init segment being appended has,
  and the `fatal` line gives the byte count of each track's init segment. `test/check.mjs` enforces that the video init segment has neither of the two (`c_hevc.mp4` carries `fiel`; the `chrm` is made by renaming it).
  The qualities Telegram additionally converts (`alts`; this video has a 1280x720 h264 tier) were **not hooked up**: mtcute's bundle doesn't expose Document parsing, so we would have to assemble the raw
  `inputDocumentFileLocation` and handle expiry of its file reference ourselves — a new download path, which we won't build before it can be verified on a TV.
- **`FILE_REFERENCE_EXPIRED` waits 2 seconds**: it is the first request of almost every playback start (the message in the list was fetched early and its file reference has expired); tg.js fetches the message again on the spot and gets a new reference,
  yet the player still did 「2 秒后接着取」 ("continue fetching after 2 seconds"). Now the data source marks the error with `freshRef`, and the first time it continues fetching immediately (log 「拿到了新的文件引用，马上从 … 接着取」 ("got a new file reference, continuing immediately from …")).

## MPEG-TS can be played; when the original can't be played, play the quality Telegram converted (2026-11-29, 1.2.13)

(The version number is not 1.3.0: versions modified by others in the diagnostic logs call themselves 1.3.0 and 1.4.0, and the same number would get mixed up; skipping past them, on the other hand, would overwrite the few TVs still connected to our update channel.)

The two biggest kinds of "can't play" in the November diagnostic logs (50 TVs, 86 logs): 「不认识的文件格式」 ("unknown file format") on 7 TVs (all the ones checked are TS written by ffmpeg, labelled MP4),
and decode errors (code=3 / 4, codec not accepted, H.264 taller than 1088, High 10) 14 times — for 6 of which Telegram had additionally converted the video to H.264.

**MPEG-TS (`ts.js`)**: the same interface as mkv.js (`readHead` / `demuxer` / `guessOffset`); once `player.js` recognises TS (`Ts.sniff`: `0x47` at 0, 188 and 376,
or 4, 196 and 388 for M2TS) it takes the MKV demuxing path (`sess.fmt` is still `"mkv"`, `sess.Dmx` is Ts or Mkv).
- Reading the header: read a whole number of packets from the beginning at once (about 1MB, at most 8MB), PAT → PMT → the first frame of each track. For video, gather the parameter sets (SPS / PPS for H.264, plus VPS for HEVC)
  until the first keyframe, and assemble avcC / hvcC ourselves (width and height parsed from the SPS; for HEVC also profile / tier / level, chroma, bit depth); for audio, assemble the stsd from the header of the first frame
  (ADTS → AudioSpecificConfig, 0x6B / 0x69 for MP3, AC-3 / E-AC-3 borrow `ac3Stsd` from mkv.js, exported in `Mkv._entry`). Then read the last 1MB of the file;
  the last timestamp minus the first is the duration. The result can be cached (`{ts: info}`, in the same cache as MKV headers).
- Demuxing: assemble PES packet by packet (a PES is only complete at the next PUSI). For video, one PES is one frame (one without a timestamp is appended to the previous frame), Annex B is converted to 4-byte lengths, AUD and parameter sets are removed;
  keyframe = IDR / IRAP or the random access flag in the packet header (I-frames of an open GOP). Inside audio PES, split at frame headers; the PES timestamp goes to the first frame that starts after it, and the following ones are derived from the sample count.
  Time is in 90kHz, counted from the first timestamp, and 33-bit wraparound is handled (`wrap.ts`). The handling of the start point, leading frames and audio no earlier than the keyframe is copied from the MKV demuxer.
- Stream types: 0x1B H.264, 0x24 HEVC, 0x0F AAC, 0x03 / 0x04 MPEG audio, 0x81 / 0x87 and DVB descriptors for AC-3 / E-AC-3; MPEG-2 video,
  MPEG-4 Part 2, AAC LATM and DTS are reported as unplayable. **0x06 private streams with no descriptor at all** (that is how AAC looks when ffmpeg writes a Blu-ray M2TS) are first taken as audio and recognised from the first frame.
- Seeking: TS has no index; guess the position from the bitrate and wait for the first keyframe (as with an MKV without Cues); on the test films it lands 0.1–2 seconds after the target. Cover frame grabs use it too (`Ts.keyframeAt`).
- Checks: `node test/check-ts.mjs test/media/ts/*` (generating commands at the top of the file): H.264 / HEVC × AAC / MP3 / AC-3 / E-AC-3, M2TS, 33-bit wraparound, open GOP,
  MPEG-2. Frame counts, keyframes and pts against ffprobe, the assembled fMP4 decoded by ffmpeg, a bitrate-based seek to 60%, cover keyframes — all correct; demuxing runs at about 1GB/s.
  Desktop playback `node test/run.mjs media/t_ts_as.mp4 media/ts/h264_aac.ts` (fast forward and rewind, seeking, playing to the end). Two steps in `deploy.sh --samples`: a TS labelled MP4,
  and an M2TS starting up (`t_ts_as.mp4` was regenerated as yuv420p + AAC: testsrc by default comes out as High 4:4:4, which the TV can't decode).

**The qualities Telegram converted (`altDocuments`)**:
- `altsOf` in tg.js keeps only those with video attributes (the 0x0 ones in the logs aren't videos), with their id; when downloading, `source(item, alt)` finds the raw document again by id in the current message,
  assembles `inputDocumentFileLocation` itself, and the DC is given separately (`downloadAsIterable` accepts `params.dcId`). When the file reference expires the message is fetched again as before, and the reference changes with it.
- On an error the player also passes a cause that is independent of the interface language (`state("error", msg, known, cause)`): `codec` (codec not accepted, taller than 1088, High 10), `decode`
  (code=3 / 4 before the first picture). `tryAlt` in app.js: no picture yet this time, and the video has an H.264 alternative → automatically play the largest tier instead (if this TV has never played H.264
  taller than 1088, only pick from those not taller than 1088), switching only once, with one hint on the screen; once there is a picture it is recorded in this video's preferences (`Store.setPrefs(fileKey, {alt})`), and next time it is played directly.
  The later reject from the `open()` of the original is blocked by `S.playGen`, so the error isn't reported a second time.
- 「清晰度」 ("Quality") in the menu opened by holding OK: the original + every H.264 tier; changing it reopens at the current position (as when changing the audio track) and the choice is remembered. The moov cache is keyed separately by `fileKey|alt:id`.
- H.264 only: the TV probably can't decode most of the AV1 tiers. Desktop `ONLY=alt node test/ui-emu.mjs`: the original is mp4v (not accepted by MSE) → automatically plays the other, remembers it, and plays it directly the next time;
  another video is switched by hand in the menu.

**A bug in 1.2.13: the same TS couldn't be played the second time it was opened** (found 11-29 on the second self-test run on the TV, fixed in 1.2.14): the player hands the TS header to the app as `{ts: info}` to be stored in
the moov cache, but `Store.putMoov` only knew `{mkv}` and MP4's `{start, bytes}`, and stored an empty `{start, bytes}`; on the second open it was read back and treated as an MP4 moov:
`Cannot read properties of undefined (reading 'length')`, treated as an incident. The desktop tests always start from an empty cache and never hit it. Now `putMoov` knows `{ts}`;
player.js and cover.js treat an empty entry of that kind as missing when reading the cache (TVs that already stored bad ones heal by themselves), and the 「播放」 ("play") line writes 「缓存是空的（1.2.13 存坏的 TS 头），不用」 ("cache entry is empty (a TS header 1.2.13 stored badly), not used").
`ONLY=ts node test/ui-emu.mjs`: play, play again (cached header), then make an empty cache entry and play again.

## A decode error before the first picture and no alternative: open once more without sound (2026-11-30, 1.2.16)

11-29, a Tizen 8 (Brazil, 1.2.14, newly installed): a 268MB MP4 (`avc1.640028` 1920x1080 + `mp4a.40.2` 2ch **24000Hz**) gave, as soon as the init segment went in,
`code=4 DECODER_ERROR_NOT_SUPPORTED @0.00`; Telegram hadn't converted a quality for it, `tryAlt` had nothing to switch to, and the screen said 「放不了」 ("Can't play"). A few minutes earlier the same TV had played a video with
`avc1.640028` 1920x960 (AAC 44100Hz), so it can decode that tier of picture. The only earlier report with the same error before November (11-11, Tizen 9) was High 10 in an MKV, with no audio track —
that was the picture. So this time it is **probably the sound**: 24kHz AAC is often HE-AAC with implicit SBR (the ASC only says AOT 2 + 24kHz, and the decoder discovers the SBR itself), but there is only this one log, and it can't be told apart.
- **Discriminating + self-rescue**: `tryMute` in app.js: `cause === "decode"` (code=3 / 4 before the first picture, not one of the known ones such as taller than 1088 or High 10), `tryAlt` didn't switch, this time sound is being played,
  and what is playing is the original (not a converted tier, not a web link: `playWeb` reopens without opts) → open once more at the same position **without sound** (`player.open(…, {noAudio})`, accepted by both paths,
  MP4 and MKV·TS; the screen says 「这部片子的声音电视解不了，没声音放」 ("The TV can't decode this video's sound — playing without sound")). If it plays, it is a sound problem: recorded in this video's preferences (`Store.setPrefs(fileKey, {noAudio})`),
  from then on it plays without sound directly (if an audio track was picked in the menu, the picked one is played), and it is **uploaded once as an incident** (`Diag.incident("出画面前解码出错，不带声音放出来了：…")` ("decode error before the first picture, played without sound: …"); this one hasn't been confirmed yet, the next log will tell);
  if it still can't be played, it is a picture problem: 「不带声音也放不了（…）：不是声音的问题」 ("can't be played without sound either (…): not a sound problem"), reported and uploaded as usual. Tried only once.
- **Logs**: in the moov line of an MP4, the audio is followed by the first few bytes of the AudioSpecificConfig, like `（ASC 1310）` (`mp4.js` records `tr.asc` when reading the esds): `1310` is AOT 2, 24kHz, two channels
  (`1190` is 48kHz two channels); one followed by `56e5…` has explicit SBR signalling (sync word 0x2b7 + AOT 5, with the next bit saying whether there is SBR; the test film ffmpeg writes is `118856e500`, saying there is none). The next log with 24kHz will show which kind it is, and whether to rewrite it as explicit SBR (`mp4a.40.5`) for the TV.
- Tested: desktop `ONLY=mute node test/ui-emu.mjs`: inside the page, the data of the audio lane after the first segment is replaced with a box whose length is only 4 (illegal; garbage made of one and the same byte doesn't work,
  the length read from it is too large and the parser just keeps waiting), and Chrome really reports `CHUNK_DEMUXER_ERROR_APPEND_FAILED` → it plays without sound, shows the hint, remembers it, and plays without sound directly the next time;
  control: the video lane is the broken one → can't be played without sound either → error page. The same two steps are at the end of `deploy.sh --samples`, where the TV's MSE really fails.
  The reference TV (Tizen 9) can decode 24kHz AAC; the reason why that Tizen 8 rejected it can't be reproduced here.

## Demux large fragmented MP4s while downloading; nothing was read after a big jump forward (2026-11-30, 1.2.17)

11-30, a Tizen 10 in the UK (already on 1.2.16): 5 episodes of the same series all have originals in `avc1.640029` 1920x1080 25fps (very dense keyframes, looks like it was recorded from a TV station), and as soon as the init segment went in it was
`DECODER_ERROR_NOT_SUPPORTED`; the same TV plays 1080p in `640028` and `4d4029`. As designed, `tryAlt` switched to the H.264 Telegram had converted — and those converted tiers are fragmented MP4,
398–566 MB for a whole episode, all of them 「超过 64 MB 的分段 MP4 还不支持」 ("fragmented MP4 over 64 MB isn't supported yet"); only one 58-second clip (16 MB) was successfully played that way. For full episodes the converted files are all larger than 64 MB, so the
"original can't be played, play the converted one" that has existed since 1.2.13 was practically never of use for videos of normal length.

**`frag.js`**: the same interface as ts.js (`readHead` / `demuxer` / `guessOffset` / `cueAt` / `cueNear`), and the player takes the MKV path (`sess.Dmx = Frag`).
Files within 64 MB are still read whole (seeks are accurate; it has played on TVs since 1.2.8).
- Reading the header: the player already has the moov (`Mp4.parseMoov(moov, null, true)` only wants what the tracks look like and the trex defaults; if the moov itself carries the samples of the first fragment, they are assembled as usual); look for the sidx and the first moof in the 64KB
  after the moov (probably already in the main lane's window), and read them together with the last 512KB of the file (a request on the TV takes 0.5–1 second; reading them one after the other would make startup one request later).
- Duration: mvhd only covers the samples the moov itself carries (often written as 0; ffmpeg without empty_moov writes the 2 seconds of the first fragment), so go by mehd → the last moof in the tail of the file → sidx → what Telegram says
  (whole seconds, passed by the app as `durationHint`) → a single extra read of the last moof that mfra points to → an estimate from the bitrate of the first fragment. The 「分段 MP4 头」 ("fragmented MP4 header") line says which one was used.
- Demuxing: walk through the top-level boxes one by one; a moof is parsed as soon as it is completely in hand (the three ways of writing the tfhd base offset, tfdt, trun, the same as `fragTable` in mp4.js), samples are sorted by file position,
  and whichever is in the window is emitted (`d.pos` stops at the first sample that hasn't arrived yet, and the window is kept up to there); when all are emitted, skip past the following mdat. Each track has its own timescale (`trOf` uses the track's own).
- Seeking: mfra / sidx are only trusted for the moof position they state, not for the time (`approx`) — when ffmpeg cuts fragments by duration, a fragment doesn't start at a keyframe, mfra writes the time of the fragment's start, and the keyframe is another
  second later; the start point is set by the first keyframe demuxed (`needStart`) and then aligned with the audio. The moofs already played are remembered (time of the first keyframe inside → position, accurate), and a seek nearby (within 8 seconds) goes by that.
  With none of these, guess from the bitrate (interpolating between the beginning, the moofs already played and the end), look forward for the next moof ("moof" immediately followed by a 16-byte "mfhd", so it can't be mistaken), and wait for a keyframe.
  The ones Telegram converts mostly have no mfra / sidx (they are made for HLS), and the guess lands one keyframe after the target (their keyframes are 1.6 seconds apart).
- **When dropping leading frames, the keyframe's duration must be stretched across them**: after a seek that drops an open GOP's leading frames, if the keyframe still uses its own duration, the next frame's decode time breaks off by three frames, MSE treats it as a discontinuity,
  and all later frames are dropped up to the next keyframe (on the desktop an x265 film was empty for a whole GOP after a seek, 「跳过空档 6.08 → 8.08」 ("jumped the gap 6.08 → 8.08")). As in ts.js, one frame is held back, with duration = up to the next frame to be emitted.
  `fragment` in mp4.js has done this for a long time.

**An old bug fixed in passing: after a big jump forward not a single byte is read** (TS since 1.2.13, and MKV without Cues, both have it). When seeking by a bitrate guess / by the index, the start point has to wait until the first keyframe is demuxed; until then
the playhead is still at the old place; the download gate (`gate`) computes what is ahead as "how far has been produced − playhead", and how far has been produced is already the seek target → a jump forward of more than 60 seconds (`AHEAD`) waits forever and reads not a single byte,
the screen doesn't move, and after 20 seconds the monitor reopens from the old place. A two-hour TS reproduces it on the desktop (neither a seek to half nor to a quarter moves, and it can't be played to the end). Now, while the start point isn't set, it is computed from the seek target (`playhead()`).
When resuming / changing the audio track has to stop at a particular second and the start keyframe is before it, playback stops at that second (`sess.exactTo`); before, a bitrate-guessed one stopped right on the keyframe.

**Logged in passing**:
- Interlaced H.264 (frame_mbs_only_flag = 0 in the SPS) writes 「隔行（PAFF / MBAFF）」 ("interlaced (PAFF / MBAFF)") in the moov / MKV / TS header line (`Mp4.avcScan`; SPS parsing moved from ts.js to mp4.js).
  Whether those 5 episodes are interlaced TV recordings will be known from the next log; if so, it is that TV's MSE not decoding interlaced H.264.
- Cover frames `WebCodecs 不支持 avc1.4d0003 / avc1.640004` ("WebCodecs doesn't support …") (same TV): a level written below 1.0 (level_idc 0–8) is now also taken as written too low and raised to what the picture size needs (`fixAvcLevel`).
- The same log also has a 1992x1080 video in `avc1.4d402a`: both tracks buffered up to several dozen seconds, the decoder emitted not one frame and reported no error, and it gave up after 90 seconds. Only this one log; nothing changed.

**Tested**: `node test/check-frag.mjs test/media/frag/*.mp4` (13 kinds: one fragment per keyframe, 5 seconds per fragment (several keyframes in a fragment), a sidx for the whole film, a sidx covering only one fragment,
the first fragment inside the moov, one moof each for audio and video, HEVC, no mfra, two of two hours each): frame counts, keyframes and pts against ffprobe, the assembled output decoded by ffmpeg, a window of at most 0.5MB;
the three ways of seeking — by the index, by what was already played, by a bitrate guess — with decode times that join up after the seek. Desktop `node test/run.mjs` (`?fragmax=1` sends small ones through demuxing while downloading too, `?hint=` stands for the
duration Telegram states): the two two-hour ones and HEVC seek and play to the end; the two-hour TS doesn't move on a seek to the middle before the fix, and plays to the end after it. `ONLY=alt node test/ui-emu.mjs`: the original can't be played → the 250MB
fragmented MP4 is played instead, and remembered. Three steps in `deploy.sh --samples`: two fragmented MP4s of 250MB and the two-hour TS, start playing, seek to the middle and continue.

## mtcute's request queue broke and downloads never got another byte; 96 kHz AAC; clap in the HEVC entry (diagnostic logs of 2026-12-09, 1.2.20)

**The download stopped, rebuilding the DC threw "reading 'sent'", and after that every download got "Connection destroyed"** (12-08, a Tizen 10 in India, 474K-EFJK, 1.2.19, twice in one evening):
the file is in DC4, the main connection in DC5; at 1004 seconds the bytes stopped, two reopens brought no bytes, and step 2, rebuilding DC4, failed after 426ms: `Cannot read properties of undefined (reading 'sent')`;
after that the two reading lanes retried every 2–8 seconds, `Connection destroyed` every single time, until the viewer reopened the app (after which it could play). After the Tizen 10 of 11-28 rebuilt its main DC, it was this same message.
- **The root is `Deque#remove` in `@fuman/utils` 0.0.21** (mtcute's `queuedRpc` is one; the latest on npm, 0.0.24, is the same): it was written after denque, but uses the absolute index into the array as if it were "the n-th item" — how many times to loop and which way to shift are
  computed from it, and the other end is shifted by one too many. When the head isn't at 0, deleting an item in the middle overwrites other items and undefined turns up. The minimal reproduction on this machine:
  push 6, take out 3, push 2 more, delete the 6th → dequeued `4, 5, undefined, 7`, and 8 is gone.
- **Who deletes an item in the middle**: mtcute cancelling a request that **hasn't been sent yet** (in `_cancelRpc`, one without a msgId goes through `queuedRpc.removeBy`). Two ways lead here: the `abortSignal` the request carries
  is aborted, or the request carries a `timeout`. Of ours, only downloads carry an `abortSignal` (`stream` in tg.js; the player aborts on seeking, reopening and switching videos, and covers abort once they have read enough); on the background thread's side,
  when a connection is invalidated (more than a minute in the background) it also aborts, on their behalf, all requests on that connection that carry an abort. With a normal connection a request is sent as soon as it enters the queue, so this is rarely hit; when the connection isn't going well (exactly when a reopen is due)
  requests are waiting in the queue, and one abort hits it.
- **The consequences match the logs**: the overwritten `upload.getFile` is never sent — the download waits for that chunk of its, the bytes stop, and the main connection keeps answering; later `reset()` (tearing down the old connection when rebuilding the DC)
  does `popFront` on the broken queue, gets undefined, reads `.sent` and throws; `recreateDc` leaves at the `existing.destroy()` step without deleting it from the table, and the half-torn-down set of connections
  stays in the table, so every request to that DC immediately gets `Connection destroyed`.
- **Three things changed**:
  1. **The installed package**: before bundling, `build/fix-deps.mjs` changes `deque.js` / `deque.cjs` in `node_modules` in place so that they first convert to a relative index (as denque does); the original text of each place
     must occur exactly once, or be already fixed, otherwise the build stops (the dependency has changed and must be matched again); after bundling, it checks that every Deque in both bundles (`tg.bundle.js`, `tg.legacy.js`, each containing two, one for the main thread and one for the background thread)
     is the fixed one. `test/deque.mjs` runs 200 rounds of random operations against an array with the version before and after the change: before, over a hundred of the 200 rounds go wrong; after, not one.
     **SHELL is not incremented**, only the fingerprint in `update/shell.json` changes (`fix-deps.mjs` is counted into `vendorPrint`): mtcute's interface hasn't changed at all, code that arrives by automatic update is just as correct on old installed
     packages (the next item is written exactly for old installed packages), and there is no reason to lock TVs with old installed packages out of updates. It is the same kind of exception as 1.1.3, when only the bundling target changed.
  2. **What arrives by automatic update**: tg.js no longer gives mtcute an `abortSignal` and does the cancelling itself — as soon as our signal aborts, the pending `next()` ends on the spot with an AbortError
     (the player and covers treat it as a cancellation as before); chunks still to be requested stop at the throttle (`hold`; even if the player's `gate` lets them through, they are no longer requested); chunks already in flight finish downloading and are thrown away; on mtcute's side the iterator
     gets a `return()` queued, and once the `next()` in hand settles its finally runs (`ended`, all download workers stop). Since it wasn't given an abort, the background thread doesn't abort on their behalf when the connection is invalidated either.
     The only extra cost is the few chunks in flight at the moment of the abort (two download connections per DC, three chunks each, at most 3MB). `test/stream-cancel.mjs` (a fake client running the real tg.js):
     no abortSignal is given; on abort, all three kinds — waiting, stuck in the throttle, having read enough and broken out — stop on the spot and request no more chunks; an in-flight chunk that only fails after the abort doesn't become an 「未处理的异常」 ("unhandled exception").
  3. **Reload if it still breaks**: when `recreateDc` in `recover(2)` fails, or "Connection destroyed" keeps coming, over a span of 15 seconds or more and without a single success in between (at the moment of a successful rebuild,
     requests in flight are also rejected once or twice), tg.js calls `onBroken`; app.js stops what is playing (saving the progress), notes this video and the reason, says 「和 Telegram 的连接坏了，正在重新打开…」 ("The connection to Telegram broke — reopening…"),
     and reloads 2 seconds later; back on the home screen it uploads one log as an incident (`Diag.incident` first needs to gather for 8 seconds, and before the reload there is no time for that; the ring of log lines is saved at pagehide, so the uploaded one contains the lines from before),
     finds that video in the history and continues from where it was (`Store.takeReopen`, valid for 5 minutes, deleted once read).
     `ONLY=broken node test/ui-emu.mjs` walks through it (breaks at 26 seconds → reload → continues from 0:26).
- Not yet provoked on a TV: the connection on the reference TV has always been smooth, and requests rarely queue; `--samples` has many seeks, so at least it shows that continuing after a cancel hasn't changed.

**96 kHz AAC** (12-08, a Tizen 9 in Israel, 7BCX-XX89, three short videos): the moov line says `mp4a.40.2 2ch 30464Hz（ASC 1010）`, `DECODER_ERROR_NOT_SUPPORTED` before the first picture;
`tryMute` played them without sound as designed, and each of them was uploaded as an incident. `ASC 1010` is AAC-LC with sample rate index 0 = **96000Hz**; 30464 is 96000 truncated to 16 bits (the one in the entry is 16.16 fixed point).
On the same TV, 44.1k (`ASC 1210`) and 48k have sound as usual.
- The sample rate in the moov line is now read from the ASC (`ascRate` in `mp4.js`, `tr.ascRate`; carried for fragmented MP4 as well); `test/check.mjs` checks against ffprobe (`j_aac96k.mp4`, with 30464 written in the entry as in what that TV received,
  made by `test/gen-extras.mjs`).
- When a video plays without sound and its audio is AAC above 48 kHz: this sample rate is remembered for the TV (`Player.learnAacRate`, localStorage `tg.aacRateBad.v1`, void after 30 days and learned again),
  and it is **not treated as an incident**; from then on, AAC at or above that rate is treated as unplayable in `audioOk` (switch to another audio track if there is one, otherwise play without sound with the hint 「96 kHz 的 AAC 这台电视解不了」 ("This TV can't decode 96 kHz AAC")), without failing once first.
  Others (whether the 24 kHz one is HE-AAC isn't confirmed yet) are uploaded as before. The last two steps of `ONLY=mute node test/ui-emu.mjs`.

**The init segment of an HEVC .mov won't go in** (12-08, a Tizen 8 in Brazil, XBZN-EY28): a 1-second iPhone-style .mov, `hvc1.1.6.L150.B0` 1920x1440, audio lpcm (unplayable to begin with, so played without sound);
the 778-byte video init segment gave `stream parsing failed` as soon as it went in, and the line says `stsd v0 1 条 hvc1[hvcC,colr,clap]` ("stsd v0, 1 entry, …"). MSE never crops by `clap` (the cropped, effective picture),
so `isoVideo` now removes it along with `fiel` / `chrm`; whether it is what makes the parser fail can't be told from one log (colr and hvcC are possible too). colr is left alone (iPhone HDR videos need it to describe themselves);
the error line now writes its kind (`colr(nclc)` / `colr(nclx)`), so the next one we run into will show it. `i_hevc_clap.mov` in `test/check.mjs` (ffmpeg writes colr(nclc); the clap is patched in by gen-extras).

**The real reason is probably the 4 zero bytes at the end of the entry (2026-12-29).** On 12-20 (9GW5-2XJM) and 12-23 (D7CC-YXXW), on two Tizen 9 TVs, an init segment with `avc1[avcC,colr(nclc)]` wouldn't go in,
and one of them didn't even have an audio track. First we suspected colr: on the reference TV (Tizen 9, Chromium 120) the init segment of the same piece of video was changed in 30 ways (colr nclc / nclx with all sorts of values, placed before avcC,
pasp 0:0, avcC with and without the High extension, 1910x994, 4K level 5.2 …) and each was fed in once; **all of them played**, and only an nclx missing its last byte gave the same error. Then we looked at the byte counts:
an init segment of 665 / 669 bytes in the logs, minus the fixed 604 and the 18 of colr, leaves only 43 / 47 for avcC, which can be exactly 39 / 43 plus 4 — QuickTime appends a 4-byte 0 after the child boxes as a terminator.
With those 4 zero bytes added, both desktop Chrome and the TV report the very message from the field, `RunSegmentParserLoop: stream parsing failed`; without them it plays: the parser reads child boxes one after another, and if what is left is too short for a box header it rejects the whole segment.
`isoVideo` / `isoAudio` now rebuild the entry whenever there is a remainder, and an nclx one byte short is dropped as well; in the logs avcC / hvcC carry their byte counts. The earlier fiel / chrm / clap cases were all written by QuickTime too:
removing those boxes rebuilt the entry, and the remainder disappeared along with them. `test/check.mjs` checks that the child boxes fill the entry exactly (`q_qt_tail.mov`, `q_qt_tail_a.mov`), and `--samples` has a step for it.

## Reopening on the spot after a pause, main-DC downloads hanging, the page freezing, no watchdog on header reads (diagnostic logs of 2026-12-13, 1.2.21)

From the fourteen uploads of 12-10…13 (ten from 1.2.20, not one of which shows "Connection destroyed" again — what 1.2.20 fixed hasn't reappeared), these were picked out and changed:

- **After a long pause, pressing play makes the monitor reopen on the spot** (7hxy3b23 three times, paused 150–612 seconds; A9WN once on 12-04): `monitor` is skipped entirely while paused, and `stuckAt` stays as it was;
  if the tick just before the pause happened to be "not moving" (on the TV the playhead doesn't move every 20ms), the first tick after continuing satisfies both "stuck for 20 seconds" and "20 seconds without bytes" (with enough gathered, gate doesn't download),
  takes the 「前方还有 N 秒拼好了的……重开」 ("still N seconds assembled ahead … reopen") branch, and throws away sixty or seventy seconds of buffer to download again — the 「0 秒前按的接着放」 ("play was pressed 0 seconds ago") in the logs and the 「（没走）」 ("(not moving)") line 2 seconds later were both caused by it.
  So the item above, "the picture doesn't move after a pause of a few minutes", was, at least in these cases, not a picture stopped for 20 seconds. **`stuckAt` / `longSent` are now cleared while paused**. Desktop reproduction:
  `node test/run.mjs "media/e_long_2h.mp4?resume=25000&prestuck=1&pre=4000"` (before the pause, playbackRate 0 for 300ms, so that the monitor's tick sees "not moving"):
  before the change 「卡了 20 秒…0 秒前按的接着放」 ("stuck for 20 seconds… play was pressed 0 seconds ago"), and t=1.84 (not moving) 2 seconds later; after the change neither, 6.56 → 8.42. TV: 「暂停 25 秒（前面攒够了）再接着放」 ("pause for 25 seconds (enough gathered ahead), then continue") in `--samples`.
- **The download of a file in the main DC hangs, and step 2 does nothing** (ffzgyehq, 6zk2zehy 12-11 02:20, 7hxy3b23): step 1, fetching the message again, came back in 1–7 seconds (the main connection works),
  step 2 said 「文件在主 DC，不拆主连接，只重开」 ("file is in the main DC, not tearing down the main connection, only reopening"), and after that still 0 bytes; on that SZ9D, reopening the app gave a picture in 6 seconds, at 1.97MB/s. Tearing down only the download connections (`reconnect()` on each of mtcute's
  `DcConnectionManager.download`) is out of reach from the main thread: the background thread only forwards a few methods of `BaseTelegramClient`, and adding one means changing `build/src/worker.js`
  (a shell change, which old installed packages can't use). So when **step 1 has succeeded within the last 90 seconds**, step 2 asks app.js to reload and continue playing on return (the soft variant of `onBroken`): it says 「下载卡住了，重新连一下 Telegram…」 ("The download got stuck — reconnecting to Telegram…"), and on return it is **not treated as an incident** (this is self-rescue, with a known reason); the same video reloads only once in ten minutes (`tg.stuckReload.v1`), and if it hangs again it only reopens as before
  and finally says the download stopped. If step 1 didn't succeed (as with a network outage, like argqyhkx, where fetching the message again got no answer in 15 seconds) it doesn't reload — without a network, reloading would only throw people back to the home screen.
  Four cases in `test/stream-cancel.mjs`, and the last three steps of `ONLY=broken node test/ui-emu.mjs`. On a TV we have to wait for one that really runs into it (log 「下载卡住了（…）：重新加载」 ("download got stuck (…): reloading")).
- **After the page has been frozen** (n8d8tsam: not one line for 9.5 minutes after 「从头 → 0.1s」 ("from the beginning → 0.1s"), and on waking `code=4 PIPELINE_ERROR_INITIALIZATION_FAILED`; 6zk2zehy, 7hxy3b23:
  the status line every 30 seconds became one every 37–101 seconds, and a 15-second timer only ran after 57 seconds):
  - Every timer of a session (monitor, first-picture detection, header-read watchdog) notes each tick (`clockTick`): when two ticks are more than 5 seconds apart, that period is deducted from "last byte", "last reopen", "had enough, wasn't asking",
    "stuck since" and the 90 seconds of first-picture detection, and one line is logged: 「计时器 N 秒没跑（页面 visible / hidden）：这段不算卡住、不算没字节」 ("timers didn't run for N seconds (page visible / hidden): this period doesn't count as stuck or as without bytes") (at most three lines per session).
    Before, the moment of waking counted all the frozen minutes as stuck and escalated all the way to 「下载停了，检查网络」 ("the download stopped, check the network"). Desktop `run.mjs "media/e_long_2h.mp4?freezeplay=25000"`
    (playhead stopped, main thread blocked for 25 seconds): before the change it counted as a real stall (`stall:1`, from which app.js shows the 「网速慢」 ("Slow connection") hint); after the change it doesn't, and one line 「计时器 25.0 秒没跑」 ("timers didn't run for 25.0 seconds") is logged.
  - The status line and the 「卡了 20 秒」 ("stuck for 20 seconds"), 「不再试了」 ("not trying any more") and 「90 秒没出画面」 ("no picture for 90 seconds") lines end with the scene at that moment: **the longest gap between two timer ticks** (for the status line, in this period; for the others, since opening),
    how many times it froze, `document.visibilityState`, and which SourceBuffer is busy (`updating`). This tells "the page froze" from "the media pipeline is stuck and a synchronous MSE call blocks the main thread".
  - **A decode error before the first picture but after a freeze isn't taken as a problem of the sound or the picture**: the `fatal` line carries the longest gap between two ticks since opening (if this error is the first thing to arrive on waking, the time since the last tick counts too);
    if it exceeds 5 seconds, cause `stale` is reported, and app.js **reopens once, unchanged, with the same audio track and the same quality** (`tryFresh`, only once per playback); only another error goes down the path of alternative quality / no sound.
    Before, `tryMute` went straight to opening again without sound, and if that played, the video was recorded as `noAudio` and had no sound from then on (in all five cases the viewer replayed it with sound within a few seconds, and it played).
    Desktop: `run.mjs "media/a_h264_fast.mp4?corrupt=audio&freeze=7000"` reports `#stale`, without a freeze it reports `#decode`; 「冻过之后」 ("after a freeze") in `ONLY=mute node test/ui-emu.mjs`;
    TV: 「冻过之后出画面前解码出错 → 先原样重开一次」 ("decode error before the first picture after a freeze → reopen once unchanged first") in `--samples`.
- **False "first picture"** (「重开 出画面 50ms」 ("reopen first picture 50ms") of jmjhmbj2; in argqyhkx, 7hxy3b23 and 6zk2zehy it is each time followed right away by 「一个字节都没来」 ("not a single byte came")): when reopening because it is stuck, `clearAll` has to wait until both
  SourceBuffers have finished removing before it moves the playhead, while the monitor only looked at "the playhead is 0.04–5 seconds after the target and not paused" — with the keyframe 0.1–4 seconds before the old playhead, the very first tick counted, `seekAt` was cleared and the spinner was hidden.
  Now the playhead must really have moved to the start point (`sess.moved`, set by the move after `clearAll` has finished clearing, by the move when an MKV's start point is set, and by a seek inside the buffer), it must not be waiting for the start point (`needStart`), and `readyState ≥ 2`.
  In the same place: the branch for "no longer stuck" (the playhead changed) no longer reports 「在放」 ("playing") in the middle of a seek / reopen — moving to the start point after clearing also changes the playhead, and the spinner used to be hidden for a second and then come back
  (visible in the state sequence of desktop `stall=0&drain=1`; gone after the change). On the desktop `SourceBuffer.remove` is done before the next tick, so the window with the old playhead can't be hit there; on the TV it can.
- **"Not a single byte received for N seconds" included the time when it wasn't downloading because it had enough** (about 110 of argqyhkx's 272 seconds, and most of 7hxy3b23's 1222 seconds): when `gate` isn't asking, `gatedAt` is noted,
  and the number of seconds shown to the viewer, as well as 「网络没有数据（N 秒）」 ("No data from the network for N s") under the spinner, are counted from the later of that and "the last byte" (`wantIdle`); the give-up line writes both (「要了 N 秒没来，最后一个字节 M 秒前」 ("asked for N seconds without getting any, last byte M seconds ago")).
  The stuck-reopen branch still looks at the last byte (「前方还有 N 秒…重开」 after a pause depends on it).
- **There was no watchdog until the moov / MKV header was in hand** (tdrnrsw9: 「moov 不在开头，跳到 50.6MB 去读」 ("moov isn't at the start, jumping to 50.6MB to read it") with nothing following for 39 seconds; argqyhkx: 「跳到 452.5MB」 ("jumping to 452.5MB") for 101 seconds, and the viewers switched videos / reopened by themselves;
  yap6gkmn: not one player log line for 2.5 minutes after opening an MKV): the watchdog before the first picture only starts once the header is in hand, the header-read requests (the main lane of `findMoov`, `readRange`) had no timeout,
  yet under the spinner it said 「正在重试」 ("retrying"). Now there is `watchHead`: 20 seconds without a single byte takes the same ladder as during playback (`stalled` is given a restart: kick this request off and continue asking from where it got to —
  `lane.kick`, with `startStream` having its own AbortController for each request; `ctl.kick` for `readRange`), and giving up is reported only once (the header-read promise no longer reports 「打不开」 ("can't open") a second time).
  「正在重试」 is only shown under the spinner if there was a reopen / escalation within the last 25 seconds, otherwise 「网络没有数据（N 秒）」. Desktop: `headstall=1` (the stream is cut at the jump to the moov at the end of the file, released after step 1)
  gets a picture at 41 seconds, `headstall=0` says the download stopped at 101 seconds, MKV (Cues go through readRange) with `headstall=1` gets a picture at 41 seconds; `node test/head-kick.mjs` (kick readRange once and it continues from where it got to,
  not a byte off; dead makes it throw); TV: 「读文件头的请求挂住 → 20 秒后看门狗重开读取」 ("header-read request hangs → the watchdog restarts the read after 20 seconds") in `--samples`.
- **No moov even after reading to the end of the file** (gewgesy7, a video of "0 MB, 0:00"): log the top-level boxes (type, size and position of the first 8), the file size and the first 16 bytes, then say it can't be played.
  In passing: files that **end right after mdat** used to 「跳到文件尾去读」 ("jump to the end of the file to read") all the same, never got a byte, and spun forever (found on the desktop with the test film without a moov); now it immediately says no moov was found.
  Test film `test/media/n_nomoov.mp4` = ftyp 24 + free 8 + a 64KB mdat; `n_nomoov2.mp4` replaces mdat with skip (assembled by `python3 -c` with struct).
- **A pause also logs a line** (tdrnrsw9, a manual upload where in the end we couldn't tell whether it was paused or stuck): 「暂停 t=… readyState … 前方 …s（页面 hidden）」 ("pause t=… readyState … ahead …s (page hidden)"), both for pauses the viewer pressed and for those app.js makes when going to the background.
- **The picture is beyond this TV** (J5KJ-KFPM, Tizen 5.5, two 3840x1608 HEVC Main10 videos, code=3 both with and without sound, two uploads as incidents): after the error without sound as well (`tryMute`),
  ask `MediaSource.isTypeSupported`: if it says yes for the codec, but no when asked again with width and height (`; width=…; height=…`), say 「这台电视解不了这部片子的画面（hvc1… 3840x1608）」 ("This TV can't decode this video's picture (hvc1… 3840x1608)"),
  without the QR code for filing an issue and not treated as an incident (`Player.beyondTv`). It is only used to explain a failure that has already happened, not to block playback up front: on Tizen 9, asking with width and height for portrait 1080x1920 H.264 also says no, though it can really be played.
  「画面太大」 ("picture too large") in `ONLY=mute node test/ui-emu.mjs`; TV: 「画面超出这台电视（带宽高问说不认）」 ("picture beyond this TV (says no when asked with width and height)") in `--samples` (with a fake isTypeSupported; there is no such film for the real TV).

## Seeks counted as stalls, Opus input sample rate, the gap at the start, pausing before the first picture, errors after switching back, Telegram rate limits and expired references (diagnostic logs of 2026-12-20, 1.3.1)

Picked from the eighteen uploads from the afternoon of 12-13…12-20 (1.2.21 / 1.2.22, twelve TVs), and changed. Ordered by the number of TVs affected:

- **The download stopped while the main connection is fine** (MR7M-M2TQ qw3y6tjf and 7YCY-SWRE xsx6zd5w with the file in DC4; TMPJ-TMQ3 hyxcp5ss with the file in main DC1): fetching the message again came back in 0.4–1.5 seconds,
  but after rebuilding DC4 (123 / 238ms), and after the reload on the main-DC one (the soft variant added on 12-13), the download still didn't get a single byte, ending in 「下载停了，检查网络」 ("the download stopped, check the network"). In the uploads from 474K-EFJK
  (kzzbtjw7, 4n37n6q4, vwp8bm5w) the main connection didn't answer for 15 seconds either, and it took 64 seconds from launch to the home screen; that is the network. The possibilities that can't be told apart: the connection has hung, the route to that DC is broken, **Telegram is rate-limiting** —
  when an account without Premium downloads too fast, `upload.getFile` gets FLOOD_PREMIUM_WAIT_N / FLOOD_WAIT_N, and for downloads mtcute waits without a word
  (`download-iterable.js` passes `floodSleepThreshold: Infinity`; `flood-waiter.js` records in the client, by method name, until when to wait, and later `upload.getFile` calls first wait that out;
  rebuilding the DC doesn't clear it; a reload clears this local record, but on Telegram's side the wait still stands). The logs can't tell them apart, so:
  - **Step 1 also probes** (`probe` of the data source in tg.js): at the same time as fetching the message again, directly `client.call({_: "upload.getFile", location, offset, limit: 4096},
    {dcId, kind: "download", floodSleepThreshold: 0, maxRetryCount: 0})`, with our own 10-second timer. `floodSleepThreshold: 0` makes both the stored wait and a new FLOOD_WAIT
    be reported on the spot; mtcute is given no `timeout` (a timeout cancels a request that hasn't been sent yet, which breaks the Deque in old installed packages, see "2026-12-09"). The background thread's port forwards `call(message, params)` unchanged
    (`TelegramWorkerPort.call` → the worker's `client.call`), so `build/` isn't touched. The line writes 「探测：N ms 拿到 4096 字节 / FLOOD_PREMIUM_WAIT_37 / 10 秒没回 / 出错 …（DC4，从 X MB 要 4KB）」 ("probe: got 4096 bytes in N ms / FLOOD_PREMIUM_WAIT_37 / no answer in 10 seconds / error … (DC4, asked for 4KB from X MB)"). recover(1) now returns `{text, wait}`.
  - **When Telegram says wait, wait** (`flood` in player.js): if the probe meets a FLOOD_WAIT, wait the number of seconds it says and then reopen, with `zeroN` reset to zero (no escalation to a rebuild, no giving up); under the spinner it says
    「Telegram 限速，N 秒后接着下」 ("Telegram rate limit: continuing in N s"), with one hint; the time waited doesn't count toward the 90 seconds for the first picture. At most 5 minutes of waiting per video; beyond that it says 「Telegram 限制了这个账号的下载速度，要等 N 分钟」 ("Telegram is limiting this account's download speed, wait N minutes"),
    not treated as an incident (Telegram's rules).
  - **What mtcute waits out by itself is logged too** (`hookLog` in tg.js): for waits over 5 seconds it says in its own log "upload.getFile resulted in a flood wait, will retry in N seconds";
    the background thread passes warnings on to the main thread's port (`TelegramWorkerPort.log.handler`), where we pick them up and log a line 「mtcute：upload.getFile 碰上 Telegram 让等 N 秒…，它自己在等」 ("mtcute: upload.getFile was told by Telegram to wait N seconds…, it is waiting by itself")
    (only the method name and the seconds are taken; the prefix contains the user ID and isn't; at most one line per method every 20 seconds).
  - **For 20 seconds after a self-rescue step, the first-picture watchdog doesn't give up** (`sess.graceUntil`): on 474K-EFJK, bytes came back three times 6.6–14 seconds after rebuilding DC4; in the 4n37n6q4 case the 90 seconds were up just 6 seconds after the rebuild finished.
  - Desktop: `run.mjs "media/e_long_2h.mp4?stall=0&flood=30"` (step 1 answers "wait 30 seconds", released after 30 seconds): waits it out and continues downloading, without escalating to a rebuild or saying the download stopped;
    three cases of 「第 1 步探测」 ("step 1 probe") in `node test/stream-cancel.mjs` (parameters as they should be, FLOOD_PREMIUM_WAIT_37 → wait 37, and saying so itself when there is no answer in 10 seconds).
- **Waiting for a seek was counted as a stall and brought up 「网速慢」 ("Slow connection")** (2btmjeqj PJ4N: every 30-second fast-forward is followed by a 「卡了 1.5–2.0s」 ("stalled 1.5–2.0s") line, and it came up 6 times; it also came up on 1.2.22's 4jg7rga2 F2EC;
  "stalled in the very second the seek finished" appears in ten or more logs): the 「出画面」 ("first picture") branch in monitor clears `seekAt` first, and further down in the same tick the "playhead changed" branch counts the `stuckAt` accumulated during the seek as a stall.
  Timers on the TV are coarse, so the first tick after a seek already sees the playhead past 0.04 seconds and both branches fall in the same tick; on the desktop, with a tick every 20ms, the first tick has only moved 0.02 seconds and that branch clears stuckAt first, so it was never seen on the desktop.
  Now, if a seek was under way during this period without movement, `stuckSeek` is noted, and it doesn't count as a stall or report one (the 「卡了 8 秒」 ("stalled for 8 seconds") one isn't reported either). Desktop reproduction: `run.mjs "media/e_long_2h.mp4?seekjank=150"`
  (each playing event blocks the main thread for 150ms, imitating the TV's coarse timers; together with serve.mjs at `LAT=1500`, so that a seek has to wait more than 1 second): before the change, four seeks recorded four 「卡了」 and stall:1…4 in the state sequence;
  after it, 0.
- **The Opus init segment is rejected and it plays without sound** (wjpw8fg9 QM7N-T645, Tizen 9: an MP4 with av01 1920x1080 + Opus 48000Hz, `Opus[dOps,btrt]`; as soon as the init segment goes in:
  "Opus AudioSampleEntry sample rate mismatches OpusSpecificBox STREAMINFO channel count"; `tryMute` played it without sound as designed and recorded the video as noAudio).
  We looked at Chromium 120's `media/formats/mp4/box_definitions.cc`: `AudioSampleEntry::Parse` checks two things for Opus — `channelcount == dops.channel_count`
  (message "…channel count mismatches…channel count") and `samplerate == dops.sample_rate` (whose message is **wrongly worded** as "sample rate mismatches … channel count").
  The logs have the latter: it compares the entry's sample rate (48000) with the **input sample rate** in dOps (the sample rate of the source, 44100 or the like). On 11-14 we thought this message was about the channel count and only changed the channel count according to dOps
  (the item in "2026-11-14"), which was wrong for this message; the channel count check exists too, and that change stays. Opus is always decoded at 48 kHz, and the input sample rate in dOps is only informative:
  `isoAudio` changes both it and the entry's sample rate to 48000 (stsdNote / the moov line writes 「声音条目改写（dOps 的输入采样率 44100 → 48000）」 ("audio entry rewritten (input sample rate in dOps 44100 → 48000)")); `opusEntry` for MKV / WebM
  likewise writes 48000 when building dOps from OpusHead (the MKV header line writes 「OpusHead 的输入采样率 44100，dOps 里写成 48000」 ("input sample rate in OpusHead 44100, written as 48000 in dOps")), and MKV headers stored in the cache earlier are fixed in place (`opusFix`).
  Desktop Chrome behaves exactly the same: `run.mjs media/o_opus441.mp4` gives `CHUNK_DEMUXER_ERROR_APPEND_FAILED: … Opus AudioSampleEntry sample rate mismatches …` before the change,
  and shows a picture and plays to the end after it. Test films `o_opus441.mp4` and `mkv/o_opus441.mkv` (`node test/gen-extras.mjs`: ffmpeg writes 48000 whatever the source is, so after making them those 4 bytes are changed to 44100);
  `test/check.mjs` and `test/check-mkv.mjs` enforce that both the entry sample rate and the dOps input sample rate of Opus are 48000.
  The video already recorded as noAudio (on that QM7N) will still play without sound; picking the audio track once in the menu makes it play with sound (`!opts.audio && pref.noAudio`).
- **An MP4 with moov at the start whose video starts later than its audio never shows a picture** (gcja3tv9 8YGN-VDFS, Tizen 8: 「90 秒没出画面，放弃：readyState 1，暂停，t=0.000，各轨 video[1.001-78.412] audio[0.000-78.530]」 ("no picture for 90 seconds, giving up: readyState 1, paused, t=0.000, tracks …"), and without the 「从头 →」 ("from the beginning →") line). Playing from the beginning with moov at the start doesn't go through `reposition` / `clearAll`, so `sess.cleared` is never set;
  the part of `watchFirstFrame` that jumps the gap at the start requires it, so it never jumped; and Samsung's MSE doesn't cross gaps. Now this path starts with `cleared = true` (there is no old buffer to clear). The moov line writes the video's edit list
  (number of entries, how long the empty edit at the start is, media_time) and, when the first frame isn't at 0, where it is (`elstNote`; whether the 1.001 is an empty edit or something else will be known from the next log). Test film `p_gap1s.mp4`
  (gen-extras: `-itsoffset 1` + `+faststart`, for which ffmpeg writes a 1-second empty edit): before the change, on the desktop, it only recovered after 20 seconds by reopening on 「出画面之前 20 秒一个字节都没来」 ("not a single byte for 20 seconds before the first picture") (it had enough and wasn't downloading;
  the one on the TV, with its 78 seconds of buffer, just waited until 90 seconds); after the change 「开头空档 0.000 → 1.000，跳过去」 ("gap at the start 0.000 → 1.000, jumping over it"), first picture in 0.6 seconds.
- **Pause pressed before the first picture, and 90 seconds later it says there was no picture** (arn2tyrq 96BY-Q3Z7, Tizen 5.5: the header of a 1.1GB MKV took 15 seconds to read, the viewer pressed OK twice in a row, `14:02:26 暂停 t=0.00，readyState 3`,
  `14:03:48 90 秒没出画面，放弃：readyState 4，暂停，… video[0.000-15.041]`): first-picture detection only accepted "playing, and the playhead past the start point". Now being paused with readyState≥2 and
  the playhead at the start point counts as first picture (「到画面 …，暂停着（出画面之前按了暂停，停在 t=… 那一帧上）」 ("first picture …, paused (pause was pressed before the first picture, stopped on the frame at t=…)")); a pause pressed by the viewer is noted in `sess.viewerPaused`, and when readyState reaches 2
  we don't `play()` on their behalf. `run.mjs "media/a_h264_fast.mp4?prepause=1"`: first picture reached (paused), and one more press gets it moving in 0.1 seconds.
- **Going to the background during playback / the page having frozen, then a decode error on return** (4jg7rga2 F2EC-2APK, Tizen 10: went to the background while paused, timers didn't run for 24.9 seconds, and on return
  `code=3 PIPELINE_ERROR_INVALID_STATE @477.53` → 「放不了」 ("Can't play")): the `stale` of 12-13 only covered the time before the first picture. Now a code 3 / 4 after the first picture, when within the last 60 seconds the timers froze
  or the app returned from the background, or it is frozen right now / the page isn't visible, also reports cause `stale` (「放着的时候解码出错（t=…），N 秒前计时器冻过、M 秒前从后台切回来：…在这里原样重开一次」 ("decode error during playback (t=…), timers froze N seconds ago, back from the background M seconds ago: … reopen once unchanged here")),
  and `tryFresh` in app.js reopens it unchanged at the place of the error (once per five minutes for the same video; before, only once per playback). `run.mjs "media/e_long_2h.mp4?freezefatal=6000"` reports `#stale`,
  `freezefatal=0` doesn't; 「放着的时候冻过之后解码出错 → 在出错的地方原样重开、接着放」 ("decode error after a freeze during playback → reopen unchanged at the place of the error and continue") in `ONLY=mute node test/ui-emu.mjs`.
- **Frozen, reopened unchanged, frozen and failed again, and it ended up playing without sound** (kzzbtjw7 474K-EFJK: frozen 22.9 seconds and failed → reopened unchanged → frozen 11.2 seconds and failed again → 「不带声音再开一次」 ("open once more without sound");
  if that had played, the video would never have had sound again): when the cause after an unchanged reopen is again `stale`, the error is reported as usual, without switching to no sound / another quality. For the case where the freeze and reopen came after the first picture, an error after the reopen isn't blamed on
  the sound or the picture either (`S.freshShown`). 「冻过、原样重开、又冻过出错 → 照常报错」 ("frozen, reopened unchanged, frozen and failed again → report the error as usual") in `ONLY=mute`.
- **8K AV1 without a playable audio track still counted as an incident after failing** (vgxpjr2v 96BY: `av01.0.16M.08 7680x4320 / 无音频` ("no audio"), code=3): "the picture is beyond this TV" was only asked
  after the error without sound as well, and for one without an audio track `tryMute` left right away. Now, with no current audio track, it asks directly (`beyondTv`), says so clearly and doesn't treat it as an incident. 「画面太大 没声音」 ("picture too large, no sound") in `ONLY=mute`
  (`test/media/ui/noaudio.mp4`).
- **After someone else signed in by QR, files in DC4 got FILE_REFERENCE_EXPIRED immediately even with a new reference** (4npz8ktt CK3G-NR4R, Tizen 8: `14:28:50 扫码登录的是另一个人` ("the one who signed in by QR is a different person"); after that, three
  videos with files in DC4 each time got 「拿到了新的文件引用，马上…」 ("got a new file reference, immediately …") and then expired again, 8–20 retries each, ending in 「下载停了：101 秒…检查一下网络」 ("The download stopped: 101 seconds… check the network"); about 300 covers in the same channel had it too,
  yet a few cover frames and one 2.9GB video could be downloaded). Two possibilities that can't be told apart: the DC4 key in the session store still belongs to the previous person (on a 401 only in the main DC mtcute does nothing at all; only `logOut` /
  `notifyLoggedOut` delete the keys of other DCs, see `highlevel/base.js`; non-main DCs are only exported again on AUTH_KEY_UNREGISTERED), or Telegram simply doesn't let this account download these files.
  - When getMe says the session is gone (401) and we are about to go to the QR screen, call `client.notifyLoggedOut()`: the authorizations of the other DCs are deleted along with it, and after the scan they are exported again for whoever scanned (the port forwards it; on the worker side it is
    `BaseTelegramClient.notifyLoggedOut`; a new store has no other keys, so deleting does no harm; peer-clash passes as before).
  - The data source (`guard` in tg.js) counts "requested with a reference just fetched (within 60 seconds) and it still expired immediately": the second time, it asks who we are on the file's DC (`users.getUsers(inputUserSelf)`,
    once over the main connection and once with `{dcId}`; log 「DC4 上的授权和主连接是 / 不是同一个人」 ("the authorization on DC4 and the main connection are / are not the same person")); if not, `notifyLoggedOut` + `getMe` (to store the saved "self" back), and count from the start;
    the third time it throws `refDead`, and the player says 「Telegram 不让下载这个文件：拿到新的文件引用也马上说过期了（试了 N 次）」 ("Telegram won't allow this file to be downloaded: even a new file reference is immediately said to be expired (tried N times)"), stops trying, and uploads it as an incident (the reason hasn't been told apart yet).
  - Four cases in `node test/stream-cancel.mjs` (same person: authorization untouched, gives up the third time; someone else: deleted, counted from the start; main DC not checked; getMe 401 deletes, a network error doesn't).
- **Whether the decoder is putting anything out** (t55yqny3 TMPJ: a 720p Telegram converted, `mp4a.40.29` ASC `eb8a0800`, 65 seconds buffered at the playhead, readyState always 1, 「在放」 ("playing"),
  and no telling whether it is the picture's or the sound's decoder that doesn't move): the 「90 秒没出画面，放弃」 line carries `getVideoPlaybackQuality().totalVideoFrames` (or `webkitDecodedFrameCount` if absent)
  and `webkitAudioDecodedByteCount`.
- **The 「接着放」 ("continue") line writes how many milliseconds really passed**, and if it isn't moving, we go on to see when it does start (「接着放之后 N ms 才走起来」 ("only started moving N ms after continuing") / 「30 秒还没走」 ("still not moving after 30 seconds")): 82yj6w2z 4NNJ was paused and in standby overnight,
  and after waking and pressing play it said 「2 秒后（没走）」 ("2 seconds later (not moving)"), but in the line 3 seconds later the pause was already at 582.00 — it was two seconds slow to start, not failing to move.
- Seen this time, needing no change: zpj653ve (an MP4 with a direct web link that doesn't honour Range is handed to video.src, error 3, known); skwzdps8 (Tizen 6.5 rejects `mp4a.40.5`, ASC `2b1188`,
  that is, explicit SBR beginning with AOT 5, and it played without sound, as designed; in the same batch, the Tizen 8 of gcja3tv9 can play `131056e59d4800`, AOT 2 plus a sync extension. The two TVs disagree,
  and rewriting the ASC was not done); Tizen 6.5 can't decode H.264 taller than 1080 either (V5JB, explained clearly).

## The picture stops while all the data is there: reopen with a new MediaSource (2026-12-20, 1.3.3, issue #10)

- **How it started**: issue #10, a TU7000 (2020, Tizen 5.5), playing at normal speed; after around twenty minutes the picture stops at 「缓冲中… 127 MB · 0.0 MB/s」 ("Buffering… 127 MB · 0.0 MB/s"), only Exit on the remote still works,
  it is the same on a phone hotspot, and the only way out is to exit and reopen. The diagnostic logs have nothing from this TV (Exit was pressed after it stopped, and nothing was uploaded; the issue doesn't give the TV's ID either). That line on the screen tells two things:
  under the spinner is how much was downloaded and how fast, not 「网络没有数据（N 秒）」 ("No data from the network for N s") — the latter is only written when "8 seconds of asking without bytes, and less than 10 seconds ahead", so there was enough ahead, and 0.0 MB/s means it had enough
  and gate wasn't downloading; the Back key is handled by the js in the page and Exit by the system, so only Exit working means key presses don't reach the page.
- **The same thing in the logs**: on 12-13 HA8P-7FY6 (Tizen 10, 1.2.19) stopped at t=2105 for more than two and a half minutes, with 68 seconds ahead, not paused, 0 MB/s; the status line every 30 seconds kept being logged as usual (the timers were running),
  yet not a single 「卡了」 ("stalled") was logged, 「卡了 20 秒…重开」 ("stuck for 20 seconds… reopen") didn't come either, and in the end the app was closed and only opened again a week later. That viewer had been fast-forwarding and rewinding all along (a string of 「快进 →」 ("fast-forward →") in the log), and in the two and a half minutes it was stopped not one press got through:
  **when the picture stops, key presses stop reaching the page as well, while the js timers keep running** — the page as a whole isn't dead, and the player can rescue itself.
- **Why it wasn't rescued before**:
  - "Not moving" compared `currentTime` for being exactly the same (`t === lastT`): when stopped the way HA8P was, `currentTime` still changes little by little, and it was never recognised.
  - Even when recognised, all that happened was, after being stuck for 20 seconds with 20 seconds without bytes, clearing the buffer on **the same** MediaSource and reopening from there (`restartAt`) — with the pipeline stuck, the clearing step itself might not even complete.
- **Now** (`monitor` in player.js):
  - **Moving or not**: only when the playhead is more than `MOVE` (0.25 seconds) away from where it last got to (`anchorT`) does it count as having moved; not having moved 1.25 seconds after `anchorAt` counts as stopped, and the stop is counted from `anchorAt + 0.25 seconds`
    (which matches the durations from the earlier exact comparison). It is recomputed at the moment of a seek's 「出画面」 ("first picture") (otherwise the period of waiting for the seek counts as a stall — on the desktop, `run.mjs a_h264_fast.mp4` measured this while the change was being made:
    「卡了 1.3s @12.3」; 0 times before the change, 0 times once it was finished). `playbackRate` 0 (the self-test making the playhead stop for a moment) is treated like a pause. A period when the page is frozen doesn't count (moved back by the gap in `clockTick`).
  - **The data is there, the playhead doesn't move**: after stopping for `STUCK_NOTE` (3 seconds) with every track still having 3 seconds or more here at the playhead (`haveAt`, the SourceBuffers' buffered, taking the track with the least), one line is logged:
    「播放头停了 3.0 秒（t=…），各轨在这里都还有 N 秒缓冲：readyState …」 ("playhead stopped for 3.0 seconds (t=…), every track still has N seconds of buffer here: readyState …"), the log is saved immediately, and 「画面停住了」 ("the picture stopped") is marked in the diagnostic log (see updates-and-diagnostics.md);
    if it is still so after `STUCK_FRESH` (10 seconds), 「…：电视的播放管线卡住了，换一个新的在 t 重开」 ("…: the TV's playback pipeline is stuck, reopening at t with a new one") is logged and cause `stuck` reported. The 20 seconds after a seek starts don't count (it is waiting for that frame),
    and neither does the time before the first picture (the monitor only starts after the first picture; before that it belongs to the 90-second rule).
  - **SourceBuffer busy all the time**: any track whose `updating` stays on for `BUSY_FRESH` (15 seconds) in a row — the clearing or appending step can't complete by itself any more — also reports `stuck`, and the line says which segment is being appended /
    that the old buffer is being removed. Not reported while paused (if it is still busy on continuing, it gets here right away).
  - **app.js**: cause `stuck` goes through `tryFresh` (the same path as a decode error after a freeze: a new MediaSource, reopened at the current position with the same audio track and quality, with the hint 「画面停住了，正在重新打开…」 ("The picture stopped, reopening the video…")),
    once per five minutes per video; the second time within five minutes the error is reported as usual, 「放不了：电视的播放器卡住了」 ("Can't play: the TV's player is stuck") (uploaded as an incident, mark removed).
  - The earlier "stuck for 20 seconds, 20 seconds without bytes" rule is still there: it is taken when the data isn't here at the playhead (assembled but not yet in the SourceBuffer, or really no bytes).
- **Not verified**: whether a new MediaSource rescues the TU7000, and whether the keys come back — if it isn't rescued and the viewer pressed Exit, the next launch uploads automatically (the mark); look at that log.
- **Cleared up later (12-21, 1.3.4): issue #10 isn't this**; it is the download in tg.js keeping every chunk until the old TV ran out of memory (see the next section); the page froze, and neither keys nor timers moved, so the detection in this section
  never ran on that TV (the log of 12-21 has no mark, and nothing was logged after the last line). The detection and reopening in this section stay, to take care of cases like HA8P where the timers keep running, the data is there and the playhead doesn't move.
- Tests: `ONLY=stuck node test/ui-emu.mjs` — `currentTime` is replaced by a value that stays in one place with jitter within 0.1 seconds (as on HA8P): one line logged and marked at 3.1 seconds, reopened with a new one and the hint shown at 10.1 seconds,
  then 1.50 seconds of movement in 1.5 seconds, the mark removed, no 「卡了 20 秒」; for another video `SourceBuffer.prototype.updating` is replaced by always true: reopened with a new one at 15.0 seconds and continued;
  the second time for the same video within five minutes: error reported, mark removed, Back returns to the list. `run.mjs`: `a_h264_fast` / `b_h264_moovend?start=30` stalled 0 times (as before the change), `stall=1`,
  `stall=0&flood=20`, `resume=8000&prestuck=1`, `freezeplay=7000`, `freezefatal=6000`, `prepause=1`, `seekjank=1500` (LAT=1500), `stall=1&drain=1`
  (RATE=500000; playing until the buffer runs dry doesn't count as the pipeline being stuck) are all as before.
  This step of `--samples` on the reference TV (Tizen 9): on 12-20 it didn't pass (it only switched to a new one after 60 seconds, the mark wasn't removed, and a few minutes later the TV turned itself off; it looked like the state shortly before a shutdown);
  rerun on 12-21, all 59 steps passed: marked at 3.3 seconds, reopened with a new one at 10.8 seconds, hint, continued, mark removed.

## Every downloaded chunk was kept; old TVs ran out of memory and the app vanished in the foreground (2026-12-21, 1.3.4, issue #10)

- **How it started**: after 1.3.3 the person from issue #10 said it was still the same. They sent a manual upload from the settings (BGX6-Z9WY, TU7000, Tizen 5.5, 1.3.3): a 3.6GB HEVC MKV was playing normally,
  the status lines every 30 seconds were all normal (over 60 seconds ahead, longest gap between timer ticks 0.1 seconds), there is nothing after the line of 00:57:57, and the next launch says 「上次在前台的时候没了（最后记到 00:58:12）」 ("vanished last time while in the foreground (last logged at 00:58:12)");
  1.3.3's 「画面停住了」 ("the picture stopped") mark wasn't set — after it stopped, js didn't run a single tick more.
- **Two more TVs with the same thing**: 7YCY-SWRE (Georgia, Tizen 6.0, 1.3.3, a 3.8GB 2560x1440 MP4) vanished in the foreground eight times in one evening, once logging a line 「计时器 16.7 秒没跑」 ("timers didn't run for 16.7 seconds") before it did;
  so did WXA4-X8VK (India, Tizen 5.5, 1.3.2). Adding up, from the download speeds in the status lines, how much each download fetched (switching videos, seeking and reopening each start a new one):
  - 7YCY on 1.2.20 (12-11) and 1.3.3 (12-20): it vanished every time after **720–860MB**, nearly the same over a dozen times; how long it was paused in between doesn't matter, and switching to another video lets it last a while longer.
  - **The same TV and the same video, on 12-18 / 12-19 running installed package 1.2.6** (on 12-17 it had marked update bundle 1.2.20 bad and fallen back to the installed package): single downloads ran on for 3862MB, 3864MB and 3581MB, all without trouble.
    mtcute is in the installed package and isn't delivered with updates, so both cases used the same one — the difference is only in our own js.
  - Tizen 5.5: since 1.2.20, BGX6 vanished at 404MB, WXA4 at 461MB, WMXF at 425–459MB; on 1.2.9–1.2.16, WMXF and QEFQ downloads of 830–893MB ended because of a seek or a switch of video.
  - Tizen 9 / 10: the long downloads of 1–3GB are mostly from before 1.2.20; since 1.2.20 there is only one of 1010MB on MTMH (Tizen 10), ended by a seek. Whether this happens on newer TVs, the logs aren't enough to say.
- **The root**: in 1.2.20 (12-09), in order not to hand mtcute an `abortSignal` (the Deque pitfall, see the 1.2.20 section above), tg.js got `cut`: the whole download shares one promise that waits for the abort (`stop`),
  and every chunk does `Promise.race([it.next(), stop])`. `stop` never settles; every race hangs a callback on it, the callback is linked to that race's promise, and the promise to its result —
  which is that 512KB chunk. The old V8 (Tizen 5.5 = Chromium 69, 6.0 = 76) keeps them all: without a seek, whatever is downloaded piles up, and it is only released when a seek / switch of video aborts that download.
  When the TV runs short of memory, the page first freezes (GC thrashing back and forth, 「计时器 N 秒没跑」) and is then killed by the system; while frozen the remote naturally does nothing, and only the system's Exit works —
  this is issue #10's "after around twenty minutes it stops at buffering and only Exit works on the remote" (in the one they uploaded this time, about 400MB were downloaded in 14 minutes).
- **The new V8 doesn't keep them**: with the same code, Node 26 on this machine doesn't grow over a 500MB download (arrayBuffers stays around 1MB), which is why the desktop tests never showed it.
- **Changed** (`nextOr` in tg.js): each chunk hangs its own abort listener, which is taken off when the chunk arrives, and on abort as well; a promise that never settles is no longer used in a race. Cancelling still takes effect on the spot (the older cases in `test/stream-cancel.mjs`).
  A new case in `test/stream-cancel.mjs`: download 300 chunks in a row; the same promise may be raced no more than once, and abort listeners must not pile up — run against the tg.js of 1.3.3 it says 「同一个 promise 被 race 了 300 次」 ("the same promise was raced 300 times").
- **The status line now carries memory** (`memNote` in player.js): 「内存剩 N MB/总 M MB」 ("memory left N MB / total M MB") (`tizen.systeminfo.getAvailableMemory`), 「JS 堆 N MB」 ("JS heap N MB") (`performance.memory`; when it isn't precise,
  Chromium only updates it once every twenty minutes). If anything sinks / grows again, the status line will show it.
- **Not verified**: whether after the fix a single download on an old TV can get past 1GB (look at later logs from 7YCY and BGX6: is 「内存剩」 in the status line steady, is there any more 「上次在前台的时候没了」).

## Diagnostic logs after 1.3.4: memory is steady; all the data arrived but playback doesn't start, all zeros at the start, a fragment at the start (2026-12-22, 1.3.5)

- **1.3.4 works on old TVs** (9 logs from 12-21…22):
  - BBGG-4PAP (Kazakhstan, Tizen 8, 828MB of memory in total): on 1.3.2 it 「在前台没了」 ("vanished in the foreground") at 361MB of a single download; on 1.3.4 it played for 50 minutes on end, one 1.1GB video from minute 30 to the end
    (this download fetched 750MB), with 「JS 堆」 ("JS heap") in the status line always at 40–45MB and 「内存剩」 ("memory left") always around 200MB.
  - HXXC-8BCE (India, Tizen 6.0): in the morning of the same day still on 1.3.3, at 406MB 「页面冻了 14.4 秒」 ("page froze for 14.4 seconds"), frozen 7 times; reopened and thus switched to 1.3.4, it played the same video to the end, 「JS 堆」 always at 36MB.
  - J9G7-BBH4 (Peru, Tizen 6.0): 「JS 堆」 always at 25MB.
  - 7YCY-SWRE and BGX6-Z9WY (issue #10) haven't uploaded anything from 1.3.4 yet.
- **All the data arrived and the TV's player just doesn't start** (BBGG-4PAP, 1.3.4): after playing the one above (fast-forwarded to the end), every video from the next one on was 「90 秒没出画面」 ("no picture for 90 seconds"):
  both tracks buffered 70–85 seconds here at the playhead, readyState always 1, `play()` not called (it is only called once readyState is 2), 7 tries in 25 minutes. Switching videos and reopening the app twice made no difference,
  and the same went for the one that had just played fine half an hour before — it isn't about the video; it looks as if the TV's player is stuck in some state. Every video gets a new MediaSource anyway, so the app can't rescue it from its side.
  On 11-28 DWYC-QATX (Tizen 10, 1.2.11) had exactly the same once after half an hour of playback (90 seconds on each of the two tracks); on one retry the picture came after 35 seconds.
  - 「解码器吐出 … 音频 0 字节」 ("decoder put out … audio 0 bytes") doesn't show that it is the sound: Samsung's MSE doesn't count `webkitAudioDecodedByteCount` (see web-links.md), while the number for video (351 / 3081 frames) was in fact going up.
  - **Changed**: when giving up with readyState below 2 and both tracks having 10 seconds or more here at the playhead (`haveAt`), the log records 「数据都到了，是电视的播放器没开始放」 ("all the data arrived; it is the TV's player that didn't start"), and the screen says
    「片子的数据都到了，可电视的播放器一直没开始放。再试一次；还不行的话，拔掉电视电源等 30 秒再开」 ("All of the video's data arrived, but the TV's player never started. Try again; if that doesn't help, unplug the TV, wait 30 seconds and turn it back on"), no longer the 「90 秒没出画面」 that sounds like a slow network. Uploaded as an incident as usual (the reason hasn't been told apart).
    `test/player.html?nostart=1` (readyState reported as at most 1): says this after 91 seconds.
  - **Not verified**: whether unplugging and restarting the TV fixes it — it is only a guess.
- **A file that starts with all zeros** (PTZ8-66V9, France, Tizen 10, 1.3.4): the first 16 bytes of a 139MB .mkv are all 0 (like an incompletely downloaded torrent file that was posted); it isn't EBML, and read as MP4 it gives
  a box with "size 0 = up to the end of the file", so it said "No moov: the media data runs to the end of the file", and the viewer tried 5 more times within 7 minutes.
  **Changed** (`zeroRun` in player.js, at the very start of `findMoov`): if the first 16 bytes are all 0, log 「文件开头 N 字节全是 0」 ("the first N bytes of the file are all 0") (looking at as much as has been read into the window) and say 「这个文件坏了：开头是空的（全是 0）」 ("This file is damaged: its beginning is empty (all zeros)"),
  treated as a limit of the TV / format, not as an incident. Test film `test/media/z_zerohead.mkv` (`node test/gen-extras.mjs`: the first 600KB of a 30-second MKV changed to 0), one step each in the desktop `run.mjs` and the TV's `--samples`.
- **A small piece before the gap at the start** (wm7ttt2q 3PA8-DSAW, Saudi Arabia, Tizen 9, the log is from 1.2.19): a 1-minute 1080p HEVC with video track `[0.038-0.058] [0.518-60.036]` —
  a 0.02-second piece at the start, then 0.46 seconds of nothing, readyState always 1, 「90 秒没出画面」. The start-gap handling of 1.3.1 only looks at the first range (it jumps only once that has gathered half a second); here the first range never reaches half a second, so 1.3.4 would hang just the same.
  **Changed** (`startGap`): skip fragments shorter than half a second; if the first range longer than half a second is within 6 seconds after the playhead, jump to its beginning. Desktop Chrome can't produce such a buffer (it doesn't accept non-keyframes after a gap),
  so `node test/start-gap.mjs` feeds in the ranges directly (the 3PA8 set, the `p_gap1s` set, a normal start, one still gathering, one beyond 6 seconds); `p_gap1s.mp4` still gives 「开头空档 0.000 → 1.000」 ("gap at the start 0.000 → 1.000") on the desktop and on the TV.
- Seen this time, needing no change: the 「下载停了：135 秒…」 ("The download stopped: 135 seconds…") of J9G7-BBH4 is a network outage on their side (at the same time none of the three update manifest addresses could be reached, and fetching the message again got no answer in 12 seconds), and the message is right;
  it 「在前台没了」 once, 15 seconds after launch, and after that the TV's clock jumped to 12-31; the reason can't be seen, and it was only this once.
- `--samples` on the reference TV (Tizen 9): in the first round, from the step 「moov 在开头、视频晚 1 秒」 ("moov at the start, video 1 second late") on, the page froze for ten-odd seconds at a time, and after that even the test server on the Mac got "No reply in 15 s"
  (on the Mac's side a local request was answered in 1ms; the last sign of life that page recorded is 12:21:33, and the next launch reported 「在前台没了」), like the time on 12-20; reinstalling the normal build and reopening the app fixed it, and that step never got as far as a single start-gap line.
  Second round, 59 of 60 steps passed: first picture in 713ms in the start-gap step, and in the all-zeros step the screen said "This file is damaged…"; the one that didn't pass was 「换成片子里的英语字幕」 ("switch to the English subtitles in the film") —
  Sintel is fetched live from archive.org, it stalled 4 times in 20 seconds (5–9 seconds) and the subtitles didn't come in time, which has nothing to do with this change.

## Switching videos right after one was fully fetched ended the next one's stream (2026-12-27)

`finish()` waits for the SourceBuffers to drain (checking every 300ms) before `endOfStream()`, but what it looked at was the global current session `S`. When a whole film has just been fetched and, while it is still waiting, the film is closed and the next one opened, `S` is the next one:
its tracks haven't been created yet, so it is "not busy", and its MediaSource was ended on the spot — code=4 "MediaSource endOfStream before demuxer initialization completes" as soon as it opens,
or "addSourceBuffer … readyState is not 'open'". It only comes up with short videos and when playing one episode after another. We ran into it while writing the desktop tests of pikpak-tizen.

Now `finish()` remembers which video it belongs to, and does nothing once the video has been switched. `node test/run.mjs "media/ui/ep1.mp4?swap=80"`: before the change 1 bad in 80 tries and 1 bad in 12 tries; after the change all 104 showed a picture.

## The download abandoned after the header was read wasn't cut off; it ate all the memory and froze the whole TV (2026-12-30, 1.5.2)

On 12-30, running `--samples` on the reference TV (Tizen 9, 1578 MB), it froze solid all four times a few minutes after Sintel (a 1.1 GB MKV on archive.org): the page froze for dozens of seconds at a time, the server on the Mac got
"No reply in 15 s", and in the end neither the remote nor :8001 nor sdb responded, and the TV had to be restarted. It was the same with 1.5.1 and with the then unreleased 1.5.2. The two times on 12-20 and 12-22 with "freezes of ten-odd seconds, No reply" were probably this too (we didn't go back to confirm).

- **What happens**: in `startStream`, when `onChunk` says stop, it simply did `return`; `finally` only took off the listener that forwards the abort, and the request itself wasn't cut off. When it has to jump elsewhere and start again (moov at the end of the file), `startStream`
  cuts off the previous one as soon as it is entered, so that is fine; **once MKV or TS is recognised, it is handed to its own header reader and nothing is started again, so nobody cut that one off**. Telegram files are requested chunk by chunk and stop when abandoned; one read directly from a URL
  (`Web.httpSource`) is requested up to the end of the file in one go, and the TV keeps pulling in the background, not stopping even when the video is closed.
- **Measured** (only one download opened, no video played, 10 MB/s): left abandoned, free memory went 832 → 605 MB in 21 seconds; aborted on the spot, 849 → 861 MB. In the round with a video playing, 866 → 240 MB in 50 seconds.
- **When it doesn't come up**: when the header is cached (no header read), when the site is slow (in the 12-29 round one chunk of the header took ten-odd seconds, and the whole round completed); for a response that says `Cache-Control: no-store`, the TV stops after 7.5 MB —
  the server used for the first comparison on the local network sent it, old and new code behaved the same, and we nearly took it for not being the cause. With `ETag` / `Last-Modified` it keeps pulling (196 MB in 21 seconds). Desktop Chrome stops at 62 MB.
- **Changed**: `finally` always does `one.abort()`. `node test/lane-abort.mjs` (two checks fail with the player.js of 1.5.1); the Sintel step of `--samples` reads the header afresh every time and checks whether the header-read request was cut off.
- **Self-test**: exits by itself when free memory falls below 150 MB, so it no longer freezes the TV; at the end it logs one line with the lowest free memory of the round.
- pikpak-tizen uses the same player.js; its data source (`cdn.js`) cuts off in its own `finally`, so it doesn't have this problem.

## The playhead walks past a hole in the video buffer and stops; impossible times in a file (diagnostic logs of 2027-01-01, 1.7.0)

- **What the log showed** (GRBX-THZZ, India, Tizen 10, 1.5.2; a 3.9 GB HEVC MKV, 1920x804, keyframes every 10 seconds): four times in ten minutes the playhead stood still with readyState 2 and 10–41
  seconds of data ahead. Every time there was a hole of 0.17 seconds (4 frames) in the video buffer in front of a keyframe, and the playhead was just **behind** it: `video[300.000-309.834 310.000-351.084]`,
  t=310.15. The sound had carried the clock across, while the video decoder was still waiting on the far side for frames that aren't there. 「跳过空档」 ("jumped the gap") only looks for a range that starts
  *after* the playhead, so it didn't fire; after 10 seconds the whole player was replaced, and the second time within five minutes the viewer got "The TV's video player got stuck". Once in the same log the
  playhead was still inside the hole (559.96 → 560.00), the jump fired, and the film simply went on.
- **Changed**: `passedHole`: playing, readyState 2, not seeking, no movement for 0.9 seconds, and the range under the playhead has a hole right before it (narrower than 3 seconds, passed less than 5 seconds
  ago) → go back to the start of that range (a keyframe), 「走过了空档，停在 … → 回到 …」 ("walked past a gap, stopped at … → back to …"). Each hole is tried once; if that doesn't help, the usual 「播放头停了」
  ("the playhead has stopped") handling takes over.
- **Checked**: `test/start-gap.mjs` feeds in the ranges from the log. On the desktop, `player.html?f=media/opengop/o_hevc.mkv&hole=10.031` removes 0.17 seconds in front of a keyframe: before the change exactly the
  state in the log (readyState 2, standing still with 62 seconds ahead), after it 0.7 seconds and it goes on. On the reference TV (`--recent`) the playhead stops *inside* the hole, where the old jump already
  helps, so the new branch has not been seen to fire on a TV yet.
- **Not known: where the holes come from.** They are not at every keyframe (310, 420, 480, 560, 720, 730). On the desktop neither a segment that starts exactly at an open-GOP keyframe nor missing leading frames
  leaves a hole. The line above shows in the next log how often it happens.
- **Impossible times** (F2EC-2APK, Australia, Tizen 10, 1.6.0): two 30-minute MP4s whose video track claims 1,707,129 minutes and a first frame at 5568 seconds, while the sound is fine. The data went in and
  never lined up, and the viewer looked at the spinner for the full 90 seconds. Above 200 hours (`badTimes`) it now says at once that the file is damaged, and logs the time scale, the first few frame
  intervals and the range of the composition offsets — whether these are negative numbers read as positive ones or garbage throughout can't be told from the old log. It is still sent as an incident
  for that reason. `media/w_badtimes.mp4`.
- From the same batch, nothing to change: QEFQ-33HE (Tizen 5.5) stops within the first second of one 720p film with 30–67 seconds buffered, and a new player doesn't help; ZDCH-39K2 (Tizen 8, 1.4.4) "the data has all
  arrived, the TV's player never started", right after another film had ended.
