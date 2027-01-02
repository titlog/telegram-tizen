# Playing Telegram videos on a Samsung TV (Tizen)

The platform findings of the sibling projects `../bilibili-tizen` and `../douyin-tizen` (devices, certificates,
deployment, log channel, MSE, the CSP pitfalls) all apply here. **Read those two CLAUDE.md files first.** This one only
records what is specific to Telegram.

**This file holds only conclusions and pointers**: the background and measurements of each matter live in `docs/`, one
document per topic (see "Topics" at the end). When something new is found, change that document and touch at most a line
or two here; do not keep a dated running log here (the user, 2026-10-26).

**Documentation in this repo is written in English** (quoted log lines and UI strings stay Chinese).

Starting point (2026-10-01): Telegram groups and channels contain a lot of videos. They play directly on a phone, but
there was no usable client on the TV. The app now also plays web links and music posted in groups.

```
app/js/app.js     UI and remote: sign-in (QR), home page (sources on the left, grid on the right), player overlay, ↓ menu (speed / audio track / subtitles), next episode, Continue watching, Recently added, film info, search, music screen
app/js/tg.js      the Telegram layer: sources (Saved Messages, groups/channels), the videos and songs in a source (the 「视频」 (video), 「文件」 (file) and 「音乐」 (music) streams merged), search, subtitle files in groups, covers, the data source for the player, forwarding
app/js/player.js  playback engine: MediaSource + two SourceBuffers for audio and video, reads samples in the order of their position in the file, builds segments of ~1 second; MKV is unpacked into blocks through mkv.js
app/js/mp4.js     our own progressive MP4 → fMP4: sample tables in TypedArrays, binary search for keyframes, builds moof+mdat (replaced mp4box); also recognises tx3g subtitle tracks
app/js/mkv.js     our own MKV / WebM: reads the header and Cues, unpacks blocks in Cluster order, computes decode times, hands over to Mp4.fragmentFrames
app/js/ts.js      our own MPEG-TS / M2TS: same interface as mkv.js (reads head and tail, joins PES and splits frames, guesses the seek position from the bitrate); the player takes the MKV path
app/js/frag.js    fragmented MP4 over 64 MB (the tiers Telegram has converted), unpacked while downloading: same interface, each moof is unpacked as soon as it arrives; seeks use mfra / sidx, moofs already played, or a guess from the bitrate
app/js/music.js   songs: downloads the whole song and makes a blob for <audio>, queue, downloads the next song ahead, skips what won't play
app/js/flac.js    FLAC software decoding (the TV can't decode FLAC): decodes to 16-bit PCM in a background thread while downloading, builds a WAV
app/js/accounts.js  multiple accounts: one session database per account (tg-session, tg-session-2…), per-person local records (scope), switching = reload
app/js/boot.js    which code this run uses: the installed package's, or a newer version that auto-update downloaded and whose signature was verified; root of trust (public key), never shipped with updates. index.html is left with only
                  the two tags config.js and boot.js; **new scripts are added to SCRIPTS in boot.js**
app/js/update.js  checks for a new version, downloads it, verifies the signature, stores it in localStorage; is itself shipped with updates
app/js/diag.js    diagnostic logs: every line goes into a ring with identities removed, and is sent to the developer on an incident or manually; the receiving address is here (config.js is not shipped with updates)
app/js/selftest.js  the part that only runs for deploy.sh --diag / --loginexpiry / --samples / --music / --forward (automatic walkthrough on the TV)
app/js/apikey.js  which API ID / Hash to use: the one entered on the TV → the plain one in the package (deploy.sh) → the scrambled one in the package (release.sh); if Telegram rejects it, back to the entry page
app/js/i18n.js    UI language: the original Chinese sentence is the key for looking up English (T("…")); follows the system language, switchable at the very bottom of the source list (Chinese, English, Spanish, Portuguese, Russian)
app/js/lang-es.js / lang-pt.js / lang-ru.js  the Spanish, Portuguese and Russian tables (I18n.add), keys matching EN one for one
app/js/subs.js    subtitles: external files (SRT/ASS/VTT, GBK/Big5 detected automatically), tx3g, MKV text and PGS bitmap subtitles, drawing them on screen
app/js/web.js     web links: resolves the video address by site rules (XHR, or a hidden frame if that fails); HLS goes to hls.js (vendor/hls.min.js), MP4 to the playback engine (httpSource); list pages act as sources
app/js/sites.js   the site rules shipped in the repo, only archive.org (asks the public API and picks an MP4; collection and search pages act as lists), shipped with updates
app/js/sites.local.js  site rules (Web.register), written locally on this machine, not in the repo
app/js/film.js    where film info and posters come from: search Wikipedia, check against Wikidata (really a film, the year matches); better none than a wrong match; asks only when that page is opened, and stores what it got
app/js/store.js   local storage: how far each video was watched (localStorage, separate per account), the last source, moov cache (IndexedDB, keeps 12, shared by the whole TV)
build/src/        mtcute bundling: worker.js (the client in the background thread) is first bundled to text and embedded in entry.js (the main thread's port + QR code)
build/src/compat.js  the APIs mtcute uses that Chromium 69 lacks; the first import of both entry and worker
build/bundle.sh   builds the mtcute bundles (shared by deploy / release): the normal one at chrome69, wasm lowered to MVP with binaryen; then the old-TV one, tg.legacy.js
build/fix-deps.mjs  fixes known bugs in the dependencies in place before bundling (the Deque of @fuman/utils), and checks after bundling that both bundles contain the fixed code
build/legacy/     the mtcute for old TVs (no BigInt, Tizen 5.0 = Chromium 63): big numbers replaced with JSBI (jsbi-bigint.js replaces whole modules, patches.mjs edits line by line), prelude63.js adds APIs
tools/syntax-verify.mjs  checks the syntax of every script in the package (including the background thread's text) against the engine of required_version (gate for deploy / release)
tools/deploy.sh   packages, writes in the reporting address and credentials, signs, installs, launches; after packaging it resets the credentials to empty (--noapi writes no credentials, to test the entry page)
tools/update-*.mjs  auto-update: update-key (the key, run only once), update-release (package and sign → update/), update-verify (offline verification, gate for deploy / release)
tools/diag-verify.mjs  offline verification of diagnostic logs: identity removal, when they are sent, names in the source that are not wrapped (gate for deploy / release)
tools/release.sh  the release package for strangers → dist/: git archive HEAD + a freshly built mtcute, credentials scrambled and written in, a one-off author certificate, read back and verified
tools/collect.mjs log collector, :8097 (douyin :8098, bilibili :8099)
test/check.mjs    offline check of mp4.js (compared with ffprobe; the fMP4 it builds is decoded by ffmpeg)
test/compat.mjs   whether compat.js fills in correctly on a fake engine without those APIs (gate for deploy / release)
test/check-ts.mjs   offline check of ts.js (test files in test/media/ts/, commands to generate them in the file header; compared with ffprobe, the fMP4 it builds is decoded by ffmpeg)
test/check-frag.mjs offline check of frag.js (test files in test/media/frag/, commands to generate them in the file header; the three kinds of seek, decode times continue correctly after a seek)
test/check-mkv.mjs  offline check of mkv.js (test files in test/media/mkv/, commands to generate them in the file header; needs ffmpeg + mkvtoolnix)
test/check-flac.mjs offline check of flac.js (13 kinds of FLAC, PCM compared byte by byte with ffmpeg)
test/legacy-bigint.mjs  random comparison of build/legacy/jsbi-bigint.js against native BigInt (gate for deploy / release)
test/check-mp3.mjs  music.js's segmented MP3 decoding (compared sample by sample with decoding the whole song, then really plays a 99-minute one)
test/check-subs.mjs check of subs.js (encodings, formats, tx3g, MKV blocks; PGS compared pixel by pixel with ffmpeg's rendering)
test/film.mjs     film.js: how a film title is taken apart, which entry counts as a match, which rating is picked (fake wiki, no outside network)
test/web-probe.mjs  the probe before playing an MP4 from a web link (httpSource in web.js): no reply → asked once more, a wrong answer → not asked again
test/i18n.mjs     every UI sentence has English and its placeholders match; no place in app.js that writes to the screen is missing its T
test/peer-clash.mjs  a person stored in the session database clashes with a new one (unique index): real mtcute IdbStorage + real tg.js, clears the cache, the session is not lost
test/recover-dc.mjs  step 2 for a stopped download: for a file on the main DC recreateDc is not called (if the main connection is torn down and can't be rebuilt, the whole client is broken); for other DCs it is called as before (gate for deploy / release)
test/knock.mjs    connects directly to the DC when a download gets no answer (knock in tg.js): the wording for reachable, no answer, and not connected; `--net` against the five real DCs (gate for deploy / release)
test/other-dc.mjs  a session-gone 401 that is only the authorization on another DC: if the main connection answers, delete the other DCs' authorizations and retry, without reloading (onlyOtherDc in tg.js)
test/head-kick.mjs  a request reading the header can be kicked (readRange in player.js: continues from what it already has, throws when dead; gate for deploy / release)
test/lane-abort.mjs  the sequential download is cut off as soon as it is told to stop (startStream in player.js: after MKV / TS is recognised; PLAYER= takes the previous version for comparison; gate for deploy / release)
test/start-gap.mjs  where to jump over a gap at the start (startGap in player.js, including fragments under half a second before it), how many zeros at the start (zeroRun) (gate for deploy / release)
test/push.mjs     how raw updates pushed by Telegram are recognised (pushed in tg.js: which chat, which messages, whether they go into the grid; the real tg.js in a vm)
test/apikey.mjs   where the API ID comes from, and the entry page: not included / included but rejected / scrambled / usable, really typing into the input fields (fake Telegram layer, screenshots logs/api-*.png)
test/run.mjs      desktop test of the playback engine (Playwright + test/serve.mjs rate-limited to imitate the TV; the simulated situations are listed in the header of test/player.html: stream cut, pause, header read cut, freeze, bad data; PAGE= for another test page)
test/chrome.mjs   which Chrome the desktop tests use: CHROME= → a fully installed Chrome for Testing in the cache → the system Chrome (a half-installed copy dies with SIGABRT)
test/web.mjs      the web link path: a real site is resolved → played → seeked (NOXHR=1 takes the hidden frame)
test/weblist.mjs  web lists: takes the first page of a real site, then two more; a list that needs sign-in should report needLogin
test/ui-emu.mjs   looking at the UI on the desktop: replaces tg.js with fake data, presses keys, screenshots to logs/ui-*.png
test/readme-shots.mjs  the README screenshots (docs/screenshots/)
docs/             topics: background and measurements (see the end); docs/screenshots/ holds the README screenshots
spike/            the probe version (mp4box) and engine measurement scripts, not packaged
```

Credentials: `~/.telegram-tizen.conf` (`TG_API_ID` / `TG_API_HASH`, applied for at my.telegram.org), not in the repo.
The TV, certificates and signing profile are taken from `~/.bilibili-tizen.conf`.

```bash
node tools/collect.mjs | tee -a logs/app.log     # terminal 1
zsh tools/deploy.sh                              # terminal 2
node test/check.mjs test/media/*.mp4             # after changing mp4.js (test files are generated with ffmpeg, see the header of test/check.mjs; the few ffmpeg can't make: node test/gen-extras.mjs)
node test/check-mkv.mjs test/media/mkv/*.mkv test/media/mkv/*.webm   # after changing mkv.js
node test/check-flac.mjs                         # after changing flac.js
node test/check-ts.mjs test/media/ts/*           # after changing ts.js (or the functions mkv.js exports to it)
node test/check-frag.mjs test/media/frag/*.mp4   # after changing frag.js (or parseMoov / rd in mp4.js)
node test/check-mp3.mjs                          # after changing parseMp3 / decodeMp3 / segPlayer in music.js
node test/check-subs.mjs                         # after changing subs.js
node test/i18n.mjs                               # after changing any text in the UI
node test/film.mjs                               # after changing film.js
node test/web-probe.mjs                          # after changing httpSource in web.js
node test/compat.mjs                             # after changing build/src/compat.js (deploy runs it too)
node test/peer-clash.mjs                         # after changing again / login in tg.js, or the mtcute version
node test/recover-dc.mjs                         # after changing recover in tg.js's data source, or the mtcute version (gate for deploy / release)
node test/other-dc.mjs                           # after changing how again / guard in tg.js handle a session that is gone
node test/head-kick.mjs                          # after changing readRange in player.js: a request reading the header can be kicked (gate for deploy / release)
node test/lane-abort.mjs                         # after changing startStream / findMoov in player.js: every stopped download is cut off (gate for deploy / release)
node test/start-gap.mjs                          # after changing the gap at the start (startGap) or the all-zero start (zeroRun) in player.js (gate for deploy / release)
node test/stream-cancel.mjs                      # after changing download cancellation in tg.js (cut / hold / nextOr, including "never race the same promise repeatedly") or onBroken (including soft, for a stuck main-DC download) (gate for deploy / release)
node test/deque.mjs                              # mtcute's request queue compared before / after the fix (build/fix-deps.mjs; gate for deploy / release, bundle.sh checks the bundles)
node test/push.mjs                               # after changing pushed / gridMsg in tg.js (how pushes are recognised)
node test/apikey.mjs                             # after changing apikey.js, the entry page, or the handling of sign-in errors (UILANG=en for English)
zsh tools/deploy.sh --diag                       # walks through diagnostic logs on the TV (7 steps, 1 minute); first start PORT=8096 node ../bilibili-tizen/tools/diag-local.mjs
zsh tools/deploy.sh --loginexpiry                # the background thread's connection expires on the QR page; checks that it reconnects and changes the code (3 steps, 2 minutes; it adds an account and then cancels)
zsh tools/deploy.sh --samples                    # walks through the films of the README section "Things to try" on the TV: archive.org resolving + 1080p continuous playback + seeking, Sintel MKV + subtitles,
                                                 # plus from test/media: two with an audio sample entry that has to be rewritten, a piece of fragmented MP4, pausing 6 seconds and resuming, a TS labelled as MP4, jumping to the middle of a 250MB fragmented MP4 and of a two-hour TS, an archive.org collection as a list, sound / picture that can't be decoded,
                                                 # added 12-13: resuming after a 25-second pause doesn't reopen on the spot, a hung header read has a watchdog, a decode error after a freeze first reopens unchanged, a picture beyond the TV's limits is explained,
                                                 # added 12-18: playback speed (set in the menu, measures how fast the playhead moves, still there after a seek, remembered for another video, set back to 1x),
                                                 # added 12-20: playing Opus with an input sample rate of 44100 with sound, moov at the start with video 1 second late, a picture beyond the TV's limits with no audio track, pausing before first picture,
                                                 # seeking forward twice doesn't count as stutter, a decode error during playback after a freeze reopens unchanged, a page freeze at 2x goes back to 1x, a stopped picture (all data present) reopens with a new player,
                                                 # added 12-22: a file starting with all zeros is reported as damaged; added 12-29: a .mov with 4 zeros padded at the end of the video sample entry; added 12-30: direct connections to DC2 / 4 / 5,
                                                 # whether the download MKV drops after reading the header is cut off (63 steps, about 6 minutes); first start RATE=0 LAT=0 node test/serve.mjs
zsh tools/deploy.sh --fit                        # picture size (issue #14): 21:9 / 4:3 test videos, each in five picture settings for 10 seconds each; starts only after OK is pressed on the remote, needs someone watching in front of the TV; also opens 「来源栏显示哪些」 ("Choose what the source list shows"); first start RATE=0 LAT=0 node test/serve.mjs
zsh tools/deploy.sh --film                       # ↓ opens the menu, Continue watching, film info (asks the real Wikipedia), pages fit the screen; plays The General from archive.org (16 steps, about 4 minutes); SELF=film node test/ui-emu.mjs runs the same steps on the desktop
zsh tools/deploy.sh --recent                     # Recently added on the real account (issue #16: answers, order, nothing missing, plays), then a hole cut into the video buffer must not stop playback (13 steps, 1 minute); first start RATE=0 LAT=0 node test/serve.mjs
zsh tools/deploy.sh --live                       # the open source follows changes in Telegram (issue #15): schedules a forward of one video into Saved Messages 30 seconds later, Telegram pushes it when due and the grid gains it by itself, then deletes it (6 steps, 1–3 minutes)
zsh tools/deploy.sh --forward                    # walks through forwarding on the real account: red-key list, Back cancels, forwarding into Saved Messages, Saved Messages is among the sources, deleting it again, pressing it while a video plays (10 steps, 1 minute)
zsh tools/deploy.sh --legacy                     # forces the old-TV mtcute on this TV (which has BigInt): plays the same video once with the normal one and once with the old one for comparison
zsh tools/deploy.sh --music                      # walks through music on the TV: MP3 → FLAC (software decoding) → M4A, changing songs, seeking, going back while it keeps playing, WAV / .wav files / MP3 / M4A that <audio> refuses played through Web Audio (16 steps); first start RATE=0 LAT=0 node test/serve.mjs
TG_UPDATE_MANIFEST=… zsh tools/deploy.sh --wakeupdate   # switching to the downloaded version on wake: finds the test version on the home page, tizen run opens another app for over a minute and then this one again, it should reload (3 steps)
node ../bilibili-tizen/tools/diag-logs.mjs --app telegram-tizen   # reads what other people's TVs have sent (--device code / <id>)
zsh tools/release.sh                             # release package → dist/telegram-tizen-<version>.wgt
node test/serve.mjs & node test/run.mjs media/a_h264_fast.mp4 "media/b_h264_moovend.mp4?start=30"   # after changing player.js (simulated situations: ?stall= (&drain=1 / &flood=N) / ?fatal=1 / ?resume= (&prestuck=1) / ?ref=1 / ?headstall= / ?corrupt=&freeze= / ?freezefatal= / ?prepause=1 / ?seekjank= (with LAT=1500) / ?nostart=1 / n_nomoov.mp4 / p_gap1s.mp4 / o_opus441.mp4 / z_zerohead.mkv, see the header of player.html)
node test/serve.mjs & node test/ui-emu.mjs       # after changing the UI, look at logs/ui-*.png (ONLY=cont / recent / refused / film / keys / mkv / acct / music / history / speed / fit / substyle / show / live / stuck / fwd / report / alt / mute / slow / scan / lang / ia / wake / broken runs only that part; ONLY=gone / pin / hide run only when asked for alone (they change accounts / change the ticks); UILANG=en for the English UI)
```
**During self-tests the app exits by itself when free memory drops below 150 MB** (log 「中止：内存只剩…」 ("aborted: only …
memory left"), 12-30: when memory is eaten up the whole TV hangs, the remote does nothing, and the user has to restart
it). **As soon as a self-test build (--diag / --loginexpiry / --samples / --music / --forward / --fit / --live /
--recent / --wakeupdate) is done, run `zsh tools/deploy.sh` to put the normal build back** (after `--wakeupdate` the TV is running
the test version's update bundle, so the normal build put back needs a higher version number than that).

## What to know before changing code

- **What happens on the TV can only be seen in the logs** (`tizen debug` won't open). Tested on the desktop does not
  mean it works on the TV: walk through it on the TV with a self-test build. **Before uninstalling any app from the TV,
  list them first, compare with each project's config.xml, and ask the user** (the bilibili client's ID is
  `BiliTvApp0.Bilibili`; it was once taken for a probe version and uninstalled). The sdb channel may be hung before a
  deployment; deploy.sh tries `shell echo` first.
- **Minimum Tizen 5.0 (Chromium 63)**. On 4.0 and earlier boot.js says outright that the TV is too old and loads
  nothing. There are two mtcute bundles, and boot.js chooses by `typeof BigInt`: the normal `tg.bundle.js` (chrome69,
  wasm lowered to MVP, APIs filled in by compat.js), and `tg.legacy.js` where there is no BigInt (big numbers replaced
  with JSBI, `build/legacy/`). Our own code is written for 63 (checked by syntax-verify; don't use `\p{}` or named
  groups in regular expressions). When the mtcute version changes, `build/legacy/patches.mjs` no longer matches and the
  build stops; it has to be matched again. → [docs/old-tvs.md](docs/old-tvs.md)
- **mtcute runs in a background thread**; `WebAssembly.compile` the wasm before giving it to it; downloads have no
  backpressure, that relies on the `throttle` hook; start positions are aligned to 512KB; after more than a minute in
  the background the connection expires and has to be reconnected (if opening a source or the source list hits this,
  reconnect and try once more, not treated as an incident); a `FLOOD_WAIT` of up to half a minute is waited out and
  retried; after too many wrong two-step verification passwords say how long to wait, not treated as an incident. →
  [docs/playback-engine.md](docs/playback-engine.md), [docs/accounts.md](docs/accounts.md)
- **Playback engine**: our own MP4 / MKV parsing + MSE; backpressure in seconds; when audio and video are far apart in
  the file they are read in two lanes; **Samsung's MSE doesn't cross gaps**, so the start position must land where both
  audio and video exist; open-GOP seeks drop the leading frames, and clear the buffer before moving the playhead; an
  H.264 level written too low is raised far enough, an avcC profile written as 0 is corrected from the SPS; at the end
  of an MKV `ended` doesn't always come; **H.264 taller than 1088 can't be decoded on Tizen 5.5 / 6.0 / 6.5** (explained
  on screen, not treated as an incident); 10-bit H.264 (High 10) and files with no playable video track from the start
  are also explained, not treated as an incident; **fragmented MP4 up to 64 MB is read in whole and its sample table
  built from the moofs** (`parseMoov(moov, whole)`), **larger ones are unpacked while downloading** (frag.js, on the MKV
  path; when leading frames are dropped the keyframe's duration has to stretch over them, otherwise MSE drops everything
  up to the next keyframe). **After a seek, while the start is not yet settled (needStart), the download computes the
  amount ahead from the seek target** (`playhead()`; before 1.2.16, TS and MKV without Cues didn't read a single byte
  when seeking forward more than 60 seconds). Interlaced H.264 is marked 「隔行（PAFF / MBAFF）」 ("interlaced") in the moov
  line. **The audio sample entry is changed to the ISO form before it goes into the init segment** (QuickTime's `wave`,
  and an Opus channel count that disagrees with `dOps`, are both refused by the TV's parser, `isoAudio()`); **the input
  sample rate in the Opus dOps is always written as 48000** (Chromium wants it equal to the entry, otherwise "Opus
  AudioSampleEntry sample rate mismatches…" and the whole segment is refused; the same for `opusEntry` in MKV, 12-20);
  the video sample entry loses QuickTime's `fiel` / `chrm` / `clap`, **and the 4 zeros padded at the end of the entry**
  (`isoVideo()`; confirmed 12-29 on Tizen 9: a few extra bytes at the end and the whole segment is refused, `colr` has
  nothing to do with it; the same for the audio entry). **MPEG-TS labelled as MP4** is explained, not treated as an
  incident (not played). **A decode error before first picture, with no converted quality available: open once more
  without sound** (`tryMute`, 11-30): if it plays, the sound was the problem, so play without sound, say so, remember it
  in the preferences (`noAudio`), and send it once as an incident; if it still fails, the picture is the problem and the
  error is reported as usual. The moov line includes the AAC ASC bytes (whether the 24kHz ones are HE-AAC is not
  confirmed yet). **When a download stops and reopening brings no bytes either, it no longer reopens endlessly**:
  `stalled` escalates step by step (reopen → fetch the message again → mtcute `recreateDc` rebuilds that DC → give up
  and explain), and logs which DC the file and the main connection are on; **for a file on the main DC, if step 1 has
  just succeeded, reload the page and come back to continue playing** (soft in `onBroken`, not treated as an incident,
  once per ten minutes for the same video, 12-13). **There is a watchdog before the header arrives too** (`watchHead`;
  20 seconds without a byte takes the same ladder, where "reopen" = kick this request off and continue asking from
  there). **Pausing clears a stuck start** (before, pressing play after a long pause reopened on the spot). **When two
  timer ticks are 5 seconds or more apart (the page was frozen), that stretch counts neither as stuck nor as no bytes**
  (`clockTick`); a decode error before first picture after a freeze reopens once unchanged and is not taken for a sound
  problem (cause `stale`, `tryFresh`); the status line and the give-up lines log the longest gap between two ticks,
  `visibilityState`, and whether the SourceBuffers are busy. First picture waits until the playhead has really moved to
  the start (`sess.moved`). 「N 秒没收到」 ("nothing received for N seconds") does not count time when enough was buffered and
  nothing was being requested (`wantIdle`). 12-20: a decode error **after first picture**, right after a freeze or after
  coming back from the background, is also reported as `stale` and reopens unchanged at the place of the error (once per
  five minutes); if an unchanged reopen gives `stale` again, the error is reported as usual and is not turned into
  playing without sound. **Being paused with the frame at the start in hand also counts as first picture**; **with moov
  at the start, playing from the beginning also jumps the gap at the start** (`cleared`; fragments under half a second
  before it are skipped, `startGap`, 12-22); **waiting for a seek doesn't count as stutter** (`stuckSeek`). Step 1 for a
  stopped download **probes** (`probe` in tg.js: `upload.getFile` of 4KB, `floodSleepThreshold: 0`, mtcute is not given
  a `timeout`; if there is no answer, one more line 「直连 DC4：…」 ("direct connection to DC4: …") = the page opens a
  WebSocket itself and sends a `req_pq_multi` (`knock`, 12-30 8GQY-DVJS: the main connection, DC5, was perfectly fine,
  DC4 gave not one byte, and rebuilding didn't help either): 「没连上」 ("not connected") means the route from there to that
  DC is down, 「通」 ("reachable") means mtcute's side is stuck in key exchange / authorization), and **when Telegram asks
  to wait (FLOOD_(PREMIUM_)WAIT) it waits that out and continues downloading**, without escalating (`flood`, at most 5
  minutes); within 20 seconds after a self-rescue step the first-picture watchdog doesn't give up (`graceUntil`); **when
  it gives up at 90 seconds with more than 10 seconds on both tracks at the playhead**, it says
  「数据都到了、电视的播放器没开始放，再试一次、不行拔电源重启电视」 ("the data has all arrived, the TV's player never started; try once more, and if
  that fails unplug the TV and restart it"), not 「90 秒没出画面」 ("no picture for 90 seconds"), 12-22; **if the first 16
  bytes are all 0** it says the file is damaged, not treated as an incident (`zeroRun`, 12-22); **a fresh file reference
  that also expires at once, 3 times in a row**, is explained and not tried again (`refDead`). **mtcute is not given an
  `abortSignal`** (cancelling queued requests with it breaks the Deque of `@fuman/utils`; in the installed package
  `build/fix-deps.mjs` fixes that before bundling). Cancelling is done in tg.js (`cut` / `hold`), **each chunk attaches
  its own abort listener and removes it when the chunk arrives; never race against a promise that never settles**
  (`nextOr`: old V8 keeps every 512KB chunk alive on that promise; in 1.2.20–1.3.3 an old TV ran out of memory after
  400–900MB in one download, the page froze and the app vanished in the foreground — the real cause of issue #10,
  12-21); the status line includes 「内存剩 N MB」 ("N MB of memory left") and 「JS 堆」 ("JS heap") (`memNote`); if the client
  is broken after all (rebuilding the DC failed, "Connection destroyed" keeps coming) the page reloads and comes back to
  continue playing (`TG.onBroken`). The AAC sample rate is taken from the ASC; AAC above 48 kHz that can't be decoded is
  remembered per TV. **Every request is aborted no matter how it ends** (the finally in `startStream`, 12-30: the one
  left behind after MKV / TS was recognised was not cut off, and one read of a direct URL asks up to the end of the
  file, so the TV kept pulling in the background, losing several hundred MB of memory a minute, not stopping even when
  the video was closed, until the whole TV hung). The same goes for a fetch that a data source opens itself: when it is
  no longer read, cut it off. After `fatal` all timers stop (`sess.dead`), and `buffered` is read through
  `sbBuffered()`. **"Not moving" is judged by whether it is more than 0.25 seconds from where it last got to** (`MOVE` /
  `anchorT`, not by currentTime being exactly the same: while stopped it still changes a tiny bit, and on 12-13 HA8P
  stood still for two and a half minutes without being noticed); **data present but the playhead not moving for 10
  seconds / a SourceBuffer busy for 15 seconds without a break = the TV's playback pipeline is stuck**, reported as
  cause `stuck`, and app.js reopens unchanged with a new MediaSource (`tryFresh`, once per five minutes; for stops like
  HA8P on 12-13, where the timers keep running and the data is there; issue #10 was first taken for this, but was really
  the memory problem above); after 3 seconds stopped it first writes a line, saves the log and marks 「画面停住了」 ("the
  picture stopped"). **If the playhead has walked past a hole in the video buffer and stands still, it goes back to the
  keyframe behind the hole** (`passedHole`, 1.7.0), without a new player; a file whose times are impossible is reported
  as damaged at once (`badTimes`). → [docs/playback-engine.md](docs/playback-engine.md)
- **Audio the TV can't decode**: DTS, TrueHD, ALAC, and **FLAC, which it claims to support** (neither MSE nor `<audio>`
  decodes it). A FLAC track in a video is treated as unplayable; FLAC in music is decoded to WAV in software by flac.js
  (a large WAV that `<audio>` refuses is played through Web Audio instead, `pcmPlayer`; real .wav files are read as PCM
  first too, 12-20); ALAC in music is recognised from the moov while downloading, explained, and skipped to the next
  song. **Some Tizen 10 / 6.0 / 5.5 TVs have an `<audio>` that refuses even MP3 / M4A** (error 4): these are played with
  `decodeAudioData` and Web Audio instead: MP3 is cut into 20-second segments decoded while playing (`segPlayer`, any
  length, issue #11), others are decoded whole (`bufPlayer`), not above 8 minutes (memory). →
  [docs/music.md](docs/music.md)
- **`video.src` (Samsung's own player) is unreliable for MP4 from the web**: MP4 in web links goes through the playback
  engine (`Web.httpSource`). Audio made into a blob for `<audio>` is fine. → [docs/web-links.md](docs/web-links.md)
- **The remote**: **when adding a feature or changing a key, first think through whether it is reasonable** (the user,
  12-31), following the habits of YouTube and of the bilibili app; when unsure, ask first. During playback ←→ seek
  (faster and faster while held), **↓ opens the menu**, and ↑ only brings up the progress bar (before 1.6.0 ↑↓ also
  seeked, and the menu could only be reached by a hold); holding OK for 650ms also opens the menu, and the automatic
  repeats while holding don't count as new presses. In the grid OK **plays only on release**, and holding it opens the
  film info (`gridHold` / `openFilm`); when OK on a card opens the player / music screen, the repeats and the release of
  that press land in there too, so OK is only accepted after it has been released once (`S.enterArmed`). At the top of
  the menu is **playback speed** (0.5–2x, set with the left/right keys; shared by all videos, remembered per account,
  kept when reopening, issue #7), the row below it is **picture size** (「原样」 "Fit" / 「放大铺满」 "Zoom to fill" / 「拉伸」
  "Stretch", also shared and remembered; zoom to fill = the `<video>` box enlarged in proportion and centred, with
  `fill`, subtitles don't move, issue #14); when subtitles are on there is a 「字幕样式…」 ("Subtitle style…") page (size /
  position / colour / background, shared and remembered; bitmap subtitles are not governed by it, issue #12); **if the
  page freezes at a changed speed (in the foreground, timers not running for 5 seconds or more), this video goes back to
  1x**, and says so; the stored value is untouched and the next video uses it as usual (`freezeAtRate`, issue #9). **The
  red key / Extra (the key with the four coloured dots) forwards** (in the grid, the player and while music plays; it is
  also the last row of the menu; lists Saved Messages and the groups / channels one can post to, private chats are not
  listed; after OK is pressed, OK is swallowed until it is released, issue #8). **CSS filters are expensive on the TV**;
  blur is done by stretching a small image. **The first item in Settings is 「来源栏显示哪些」 ("Choose what the source list
  shows")** (issue #14, one per account): what is unticked does not appear in the source list, search results, history
  or the forward list, and 「以后新出现的：不显示」 ("new ones: hide") = only what is ticked is shown; **anything put into the
  source list goes through `setRail`, and every place that lists videos goes through `itemShown`**; 「继续观看」 ("Continue
  watching") is derived from the history and goes through `shown` first: hidden groups must not make this item appear;
  「最近新增」 ("Recently added", issue #16) lists only chats that are in the source list (`recentShown`).
  1.4.1 has an optional PIN: **normally no trace is left in the source list** (the user: a hint that something is hidden
  only gives it away); the first row of this page shows them temporarily, and going to the background / exiting / 「锁上」
  ("Lock") hides them again (`relock`). 1.4.3: **each chat's tick is remembered separately** (`keep` / `hid`; only chats
  never chosen follow 「以后新出现的」; up to 1.4.2, changing that row rewrote only what was listed at that moment, and ticks
  not in the table were lost), and after saving it is read back and compared; **in the settings page, the tick list and
  the menu, after OK is pressed no further OK is accepted until release** (`S.okSwallow`: the remote repeats while
  held); in the source list it opens only on release, and holding opens a small menu 「在来源栏里藏起来」 ("Hide from the source
  list") (`railHold` / `openSrcMenu`; when it pops up, the press still being held is swallowed too). **The open source
  follows changes in Telegram** (issue #15): Telegram already pushes new and deleted messages to this session (mtcute
  called `updates.getState` when connecting); tg.js listens to `onServerUpdate` (`pushed`; **mtcute's updates loop is
  not started and the shell is not changed**), app.js takes the first page and inserts what is new, removes what was
  deleted directly, and if not on the home page waits until returning to do it (`onLive`); what the push misses is
  caught by the source-list round, which looks at whether the last message changed. The TV's own forwards and deletions
  are not pushed to itself (self-tests use a scheduled forward). → [docs/interface.md](docs/interface.md)
- **UI text**: written in Chinese, wrapped in `T()` (app.js) / `tx()` (other files); the English is in i18n.js,
  **Spanish, Portuguese and Russian are in lang-es.js / lang-pt.js / lang-ru.js, and a new sentence is added to all four tables**; checked by
  `test/i18n.mjs`. **If the UI language was never chosen manually it follows the system language and nothing is stored**
  (before 1.2.9 a new foreign user's second launch turned Chinese; values stored as zh that way are changed back to en
  once, `tg.lang.fix1`). A choice made in the menu is also recorded in `tg.lang.menu`: **when the installed package is
  older than 1.2.9, zh is stored, the system is not Chinese and this record is missing, it was stored by the old
  installed package after a fallback to it**; it is deleted and the system language is followed (12-20). →
  [docs/interface.md](docs/interface.md)
- **Privacy**: group names, film titles, file names, search terms, addresses, account names and IDs written to the log
  always go through `Diag.priv()`, checked by diag-verify. **The API ID / Hash go in neither the repo, logs, issues nor
  release notes.** → [docs/updates-and-diagnostics.md](docs/updates-and-diagnostics.md),
  [docs/release-package-and-api-id.md](docs/release-package-and-api-id.md)
- **Auto-update**: takes effect at the next launch; **on waking after half an hour or more asleep, while on the home
  page or when leaving playback back to the home page, it reloads and switches once the network is up** (`Update.onWake`
  / `applyWhenOnline`, 1.2.18; from 1.2.19 it waits for the network first; if there is no network for 40 seconds, or the
  viewer presses a key while it waits, it doesn't switch this time; it doesn't switch on search results or history on
  the home page, or on other screens). An update bundle that starts and has a js error within two seconds falls back to
  the installed package next time; one that vanished without an error gets another try, and is marked bad only after two
  in a row (boot.js, which only travels with the installed package). A manual upload of fewer than 5 lines is not sent.
  **A crash and an exit can be told apart**: `tg.diag.life` records whether this run ended in the foreground / in the
  background / exited, and if the last run ended in the foreground the next start logs a line 「上次在前台的时候没了」 ("vanished in
  the foreground last time"); after a page freeze the ring is saved at once (`Diag.flush`, normally every 15 seconds).
  **The picture stopped and the app vanished before it moved again** (`stuck` in `tg.diag.life`, set by the player and
  cleared when it moves again): the next start uploads it as an incident (issue #10). mtcute (anything under `build/`)
  and hls.js are not shipped with updates; changing them means a new shell, so `SHELL` goes up by one; the exception,
  when only the build target or missing APIs change, is to change the fingerprint in `update/shell.json` (1.1.3 and
  1.2.0 were like that). → [docs/updates-and-diagnostics.md](docs/updates-and-diagnostics.md)
- **Multiple accounts**: local records use `Accounts.scope()`; people are recognised by user ID. A session ended
  elsewhere (401) goes back to the QR page — **ask the main connection first**: if it answers, only an old authorization
  on another DC was revoked; delete it and retry, no reload (`onlyOtherDc`; 12-20 HA8P reloaded every 5 seconds, and
  1.3.2 was marked bad); **when getMe says it is gone, first `notifyLoggedOut` to delete the other DCs' authorizations**
  (otherwise, after a different person scans, the DCs that serve the downloads still hold the previous person, and file
  references expire every time, 12-20); if a different person scanned, this row is changed to them; groups / channels
  that can't be entered are explained, not treated as an incident, and removed from the source list. **Phone numbers and
  usernames in the session database's `peers` table are unique indexes**: if a person with another id holds one, the new
  person can't be stored, and mtcute only says "IDB transaction was aborted" (11-26, scanning after an account was
  deactivated, issues #5 / #6): clear `peers` / `messageRefs` and try again (`clearPeers`, `test/peer-clash.mjs`). →
  [docs/accounts.md](docs/accounts.md)
- **README.md is in English** (shown by default on GitHub), the Chinese one is README.zh.md; there are two sets of
  screenshots. → [docs/readme-screenshots.md](docs/readme-screenshots.md)
- **Not yet verified on a TV**: a real Tizen 5.0 device (on other people's 5.5 / 6.0 / 6.5 TVs it plays, 12-20); whether
  AC-3 has sound (on other people's 5.5 / 8, playing AC-3 gives no error and is watched to the end, but the logs can't
  tell whether it was heard); a hold on a real remote; the next-episode countdown; switching the UI language; adding /
  switching / signing out accounts; entering the API ID on the TV with the remote; whether MP3 / M4A that `<audio>`
  refuses can be decoded with `decodeAudioData` (WAV can on Tizen 5.5, 55MB takes 60 seconds, 12-18; MP3 / M4A not seen
  yet); whether Tizen 5.5 accepts the init segment once `fiel` / `chrm` are removed; whether reloading rescues a stuck
  main-DC download (12-18 TMPJ was the first real trigger, and it **was not rescued**: still 0 bytes after the reload);
  whether Telegram is rate-limiting when a download stops (log 「探测：FLOOD_PREMIUM_WAIT_…」 ("probe: …") /
  「mtcute：upload.getFile 碰上 Telegram 让等」 ("mtcute: upload.getFile was asked to wait by Telegram")); whether file
  references that keep expiring after a different person scans come from an old authorization on another DC (log
  「DC4 上的授权和主连接…是不是同一个人」 ("whether the authorization on DC4 and the main connection … are the same person")); the sound
  at speeds other than 1x (the logs can't tell, it has to be listened to); the four-dot key on a real remote (log
  「按 Extra」 ("pressed Extra") or 「按 ColorF0Red」 ("pressed ColorF0Red")); whether it still crashes after a freeze at a
  changed speed goes back to 1x (issue #9: whether 「页面冻了 N 秒，播放速度是…」 ("the page froze for N seconds, the playback speed
  was …") is followed by 「上次在前台的时候没了」); whether the remote's Exit key goes through `pagehide` / `visibilitychange` (if
  it does, 「上次在前台的时候没了」 only leaves crashes); whether a new MediaSource rescues a stopped picture (whether
  「电视的播放管线卡住了，换一个新的…」 ("the TV's playback pipeline is stuck, switching to a new one…") is followed by 「重开 到画面」 ("reopen,
  first picture"), and whether there is an upload with 「上次放片子时画面停住了」 ("the picture stopped while playing last time"));
  whether on the two TVs of issue #10 (7YCY-SWRE, BGX6-Z9WY), from 1.3.4 on, 「内存剩」 ("memory left") in the status line
  stays steady, and whether there is still 「上次在前台的时候没了」 (on other old TVs it was seen to be steady on 12-22: 750MB in
  one download on BBGG Tizen 8, and the 「JS 堆」 ("JS heap") on HXXC / J9G7 Tizen 6.0 doesn't grow); whether unplugging
  the TV and restarting it fixes 「数据都到了、播放器没开始放」 ("the data has all arrived, the player never started") (12-22 BBGG:
  neither another video nor reopening the app did); whether the picture setting 「放大铺满」 ("Zoom to fill") (the box is
  larger than the screen) looks right on the TV (`--fit` on 12-27 had nobody watching: the numbers of the box are right
  and it kept playing, but nobody has seen the picture; `--fit` has to be run once with someone in front of the TV);
  whether the TV receives the push for a deletion when a video is deleted on the phone (`--live` can only feed a fake
  one: one's own deletions are not pushed to oneself; log 「里删了 N 个（Telegram 推过来的）」 ("deleted N in … (pushed by
  Telegram)")); whether new videos posted by others in a big channel are pushed (「新来了 N 个（推送说新来了」 ("N new ones (a push
  said there are new ones") or 「（来源栏刷新时看到最后一条消息变了」 ("(the source-list refresh saw that the last message changed")).
  Cross these off only after seeing such logs. Crossed off on 12-20: 「字节又来了」 ("bytes are coming again") (after
  rebuilding a non-main DC they came back within 4–14 seconds six times; there were also rebuilds after which they
  didn't); not playing after a long pause (hasn't appeared since 1.2.21, and resuming after a night in standby moved
  too); changing the audio track reopens at the same place.

## Topics (docs/)

- [playback-engine.md](docs/playback-engine.md) — probe version → production engine, mtcute pitfalls, reading in two
  lanes, engine problems found from the diagnostic logs of other people's TVs
- [mkv-subtitles-audio.md](docs/mkv-subtitles-audio.md) — videos sent as files, MKV, changing audio tracks, subtitles,
  playback menu, next episode, search
- [web-links.md](docs/web-links.md) — site rules, hidden frame, Cloudflare, lists as sources, archive.org, `video.src`
  can't play MP4 from the web
- [music.md](docs/music.md) — music mode, which audio formats the TV can play (measured table), FLAC software decoding
- [interface.md](docs/interface.md) — requests the user made while using it on the TV, keys, covers, Chinese and
  English, history, Continue watching, film info
- [accounts.md](docs/accounts.md) — one session database per person, switching, signing out, going to the background on
  the QR page
- [release-package-and-api-id.md](docs/release-package-and-api-id.md) — which API ID the release package carries,
  scrambling, at which step it is rejected, the entry page
- [updates-and-diagnostics.md](docs/updates-and-diagnostics.md) — signed update bundles, the shell, what the diagnostic
  logs send and when
- [old-tvs.md](docs/old-tvs.md) — won't open on Tizen 6.0 (1.1.2), Tizen 5.5 support (1.2.0), Tizen 5.0: the mtcute
  without BigInt (1.2.2)
- [readme-screenshots.md](docs/readme-screenshots.md) — how the README screenshots are taken, the films' copyright,
  pitfalls of cutting clips

## Releasing a version

1. Change the version number in `app/config.xml` and `PACKAGED_FALLBACK` in `app/js/boot.js` (they must match, checked
   by update-verify), and commit. If mtcute / hls.js changed, `SHELL` goes up by one (anything under `build/` counts,
   including the bundling parameters in `bundle.sh` and `compat.js`; for the exception of only changing the build target
   or adding missing APIs, see above).
2. `node tools/update-release.mjs` (takes `git archive HEAD`, refuses if `app/` or `build/` has uncommitted changes),
   `git add update && git commit -m "Update bundle x.y.z" && git tag vx.y.z && git push origin master vx.y.z` — the tag
   must be pushed together with it: the manifest is fetched from master, the bundle from the tag.
3. `zsh tools/release.sh` produces the wgt, then `gh release create`; the notes are English first, `---`, then Chinese,
   and the sha256 last (the user asked for this on 10-26; the older release notes were all changed to this too).
4. TVs with 1.1.0 or later installed update by themselves.
5. Nothing to do for Apps2Samsung's community catalogue (the installation method the README recommends): every day it
   fetches the new wgt from `releases/latest` by itself (`packages/titlog__telegram-tizen.json` in
   `Apps2Samsung/tizen-community-packages`, picking the asset by `telegram-tizen-.*[.]wgt$`), so the wgt must always be
   named `telegram-tizen-<version>.wgt`.
