# Interface: the user's requirements, covers, bilingual Chinese and English UI

> This is a topic file that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now; what
> follows is the background and the measurement records, kept as they were written at the time, with the dates of that
day.

## Conclusions

- The user's habit: they create a group of their own, forward videos into it on the phone, and open them on the TV. The
  app starts straight in the last source.
- The grid has three columns and fills the full width; it scrolls only when the row being selected is not fully visible,
  and only until it is just fully visible. During playback ←→ seek, faster and faster while held (starting at 15
  seconds), **↓ opens the menu**, ↑ brings up the progress bar (12-31, see "Keys").
- Covers: cache → channel cover → Telegram thumbnail → if too dark, decode one frame from the middle of the video
  (WebCodecs) → for films, look for a Wikipedia poster → title card. **CSS filters are expensive on the TV**; blurred
  backgrounds are made by stretching a small image.
- Several languages (Chinese, English, Spanish, Portuguese, Russian): UI text is written in Chinese and wrapped in `T()` /
  `tx()`; the English dictionary is in i18n.js, Spanish, Portuguese and Russian are in lang-es.js / lang-pt.js / lang-ru.js (`I18n.add`,
  anything missing falls back to English); **if the language was never chosen by hand, it follows the system language and
  nothing is stored** (the rule before 1.2.9, "a TV already in use before the upgrade is set to Chinese", switched new
  foreign users to Chinese the second time they opened the app, and was removed; those it had stored as zh are changed
  back to en once, `tg.lang.fix1`, see "UI language"). Checked by `test/i18n.mjs`.
- **Continue watching** (「继续观看」, 2026-12-31): above 「播放记录」 ("History") in the source list; when nothing is half-watched
  the entry is not there. It is derived from the history + how far each was watched, not recorded separately; a series
  lists only the episode watched most recently, and once that is finished it is replaced by the next one
  (`Store.upNexts()`, `tg.upNext.v1`). Hidden groups do not count. `ONLY=cont node test/ui-emu.mjs`.
- **Recently added** (「最近新增」, issue #16, 2027-01-02): between Continue watching and History: the newest videos of all the groups and channels in the source list, mixed, newest first.
  Not there when the list has only one chat. `ONLY=recent node test/ui-emu.mjs`, on the TV `--recent`.
- **Film details** (2026-12-31): hold OK on the grid. Films are looked up in Wikipedia + Wikidata (film.js); for
  everything else the channel's caption is shown. `node test/film.mjs`, `ONLY=film node test/ui-emu.mjs`.
- **History** (in the source list, 2026-10-26): an entry is recorded as soon as playback starts (for music, only the
  track that was picked), one list per person, most recent first, at most 200 entries, stored in `Store.history()`. Only
  "which message of which chat" is stored (mtcute's document objects cannot go into localStorage); on opening,
  `TG.byRefs` groups them by chat and fetches them back with getMessages, skipping deleted messages and channels the
  user has left; for web links the address and title are enough. The card shows which group it is from, how far it was
  watched, and the date it was played. Like search, it is not remembered as the "last source". 「清空播放记录」 ("Clear
  history") in Settings only clears on the second press. `ONLY=history node test/ui-emu.mjs`.
- **When something goes wrong, let the viewer know they can report it** (2026-10-26: a viewer who sees nothing but an
  error line probably just stops using the app): the startup failure page, can't play, can't load a source / the history
  / a web list, and search errors all put a QR code under the error with the line
  「反复出现的话，用手机扫这个码到 GitHub 留个 issue，开发者会尽快想办法解决」 ("If this keeps happening, scan this with
  your phone to open an issue on GitHub — the developer will look into it as soon as possible"); the same code is always
  shown on the right of the settings page. The code opens a prepared new issue whose body contains only the TV code, the
  app version and the Tizen version — what went wrong is not filled in (with diagnostic logs on it can be looked up by
  the TV code), which is what keeps the code short (118 characters, version 7); at 240px each module is a little over 5
  pixels, so it can be scanned from the sofa. If mtcute did not load there is no TGLib to draw the code, so the address
  is written out. Errors thrown during startup used to leave the screen unchanged (on the QR sign-in page the code simply
  stopped being replaced); now, if the home screen has not been reached, they go to the startup failure page. When music
  can't be played no code is shown: it skips to the next track after 3 seconds. `ONLY=report node test/ui-emu.mjs`.
- **Playback speed** (issue #7, 2026-12-18, 1.2.22): the top row of the menu during playback; left/right step through
  seven values from 0.5x to 2x; all videos share one value, stored per account (`Store.rate()`, `tg.rate.v1`), and it is
  still in effect after reopening the app; when it is not 1x it is written after the time in the overlay. It sets
  `defaultPlaybackRate` + `playbackRate`, and checks again once metadata is available and on `playing`.
  `ONLY=speed node test/ui-emu.mjs`; on the TV, the last few steps of `--samples` measure how fast the playhead moves. If
  the page freezes at a non-1x speed, that video is put back to 1x (issue #9, 12-20, 1.3.2). See "Playback speed" below.
- **Forward** (issue #8, 2026-12-19): on a grid card, the video being played or the track being played, press the red key
  (ColorF0Red) or Extra (the key with four coloured dots) to list Saved Messages + the groups / channels that accept this
  kind of content (`TG.targets`); OK forwards to it (`forwardMessagesById`). It is also the last row of the menu during
  playback. Private chats are not listed, nor is the chat the video is in; the cursor lands on the one last forwarded to
  (`tg.fwdLast.v1`). If the source has content protection on, no list pops up and the app says so directly.
  `ONLY=fwd node test/ui-emu.mjs`; on the TV, `--forward`. See "Forward" below.
- **Picture size** (issue #14, 2026-12-27): the row under playback speed in the menu: Fit / Zoom to fill / Stretch
  (「原样」 / 「放大铺满」 / 「拉伸」), shared by all videos, one per account (`tg.fit.v1`). Zoom to fill = the
  `<video>` box is laid out larger than the screen in the video's own aspect ratio, centred, `object-fit: fill`; Stretch
  = `object-fit: fill`. Subtitles do not move with it. `ONLY=fit node test/ui-emu.mjs`; on the TV, `--fit` (needs a
  person watching). See "Picture size, and choosing what the source list shows" below.
- **Choosing what the source list shows** (issue #14): the first item in Settings, one per account (`tg.srcShow.v1`).
  Anything unticked is absent from the source list, search results, history and the forward list, and web lists posted
  inside it are not listed either; 「以后新出现的：不显示」 ("New groups and channels: hide") = show only what is ticked.
  `ONLY=show node test/ui-emu.mjs`. **1.4.1 added a PIN** (`tg.pin.v1`, optional per account): normally the source list
  shows no trace; the first row of this page, 「显示藏起来的，直到退出应用」 ("Show hidden until I quit the app"),
  brings them out temporarily; going to the background / quitting / pressing 「锁上」 ("Lock") at the bottom of the
  source list puts them away again; with a PIN set, entering this page and signing out of the account ask for it first.
  `ONLY=pin node test/ui-emu.mjs`. See "PIN" below.
  1.4.3: each chat's tick is recorded separately (changing "New groups and channels" no longer loses the ones not in the
  table), the auto-repeat of a held OK no longer keeps toggling, and holding OK in the source list can hide a source
  directly. `ONLY=hide node test/ui-emu.mjs`. See "Unticked sources tick themselves again" below.
- **The open source follows Telegram** (issue #15, 2026-12-27): when a video is forwarded on the phone into the group that
  is open, it is inserted at the front of the grid within a few seconds and the app says 「这里新来了 N 个」 ("N new
  here"); when it is deleted on the phone, it is removed from the grid. This listens to the updates Telegram was already
  pushing to this session (`pushed` in tg.js, `TG.onChange`) and does not start mtcute's updates loop.
  `node test/push.mjs` (how pushes are recognised), `ONLY=live node test/ui-emu.mjs` (how the grid changes); on the TV,
  `--live`. See "The open source follows changes" below.

### The interface and the user's requirements (2026-10-01, raised by the user while using it on the TV)

- No Saved Messages: the user is used to **a group they created themselves** (find a video on the phone, forward it in,
  open it on the TV and it plays). The app starts straight in the last source.
  (Changed on 12-20: Saved Messages is listed too, see "Saved Messages is a source too" in the "Forward" section.)
- The source list on the left lists only chats that have videos (each is asked once for its `searchMessages` count, and
  the result is stored in `tg.srcCount.v1`); it is collapsed while browsing videos, and pressing left slides it out over
  the grid.
- The video grid has three columns and fills the full width, with no top bar (the group name is not shown). The selection
  outline is 5px larger than the card, so the first row needs 12px of space above it, otherwise `overflow:hidden` cuts it
  off.
- **The grid scrolls only when the row being selected is not fully visible, and only until it is just fully visible**
  (10-02). In the first version the focused row always stayed in the second row's position: to pick the middle one of the
  first row, one press of up slid the whole row down and the eye had to follow it. One screen holds two full rows + part
  of a third (card 450, row pitch 470, visible 1030).
- Seeking gets faster and faster while held: ←→ starts at 15 seconds (changed from 10 seconds on 10-02), ↑↓ starts at 1
  minute; two presses of the same key less than 0.4 seconds apart count as holding; the actual jump happens only 0.7
  seconds after the key is let go.
- Titles: the first line of the caption; if it has 《》, the part inside the title marks is used; for #tags only the # is
  removed (film titles are often written as tags: 「《#黑鹰坠落 国语 高清》」, "#Black Hawk Down, Mandarin, HD").

### Covers

Order: local cache (the `cover` table of the IndexedDB database `tg-moov`) → for films (≥40 minutes), look for a
Wikipedia poster → Telegram thumbnail → if it is too dark (average brightness < 24) or missing, decode one frame from the
middle of the video → if all of that fails, show a title card (background colour computed from the title).
- **The thumbnail of many large files is the very first frame, pure black** (two films both had brightness 0, and are
  black blocks on the phone too). The first version assumed the thumbnail had not loaded; in fact the title placeholder
  layer on top was covering the img (DOM order) — this was only found when the user took a photo.
- **Frames are grabbed with WebCodecs**: a `<video>` frame cannot be drawn onto a canvas (hardware video layer, measured
  in the Douyin project), but WebCodecs can decode a single keyframe on its own. H.264 1080p: 1.7 seconds to read, 0.5
  seconds to decode. **4K HEVC Main10 cannot be decoded**: default / prefer-hardware reports `Decoding error`,
  prefer-software reports `Error during flush`, and three different positions all gave the same. The decoder occasionally
  produces no frame and no error, so each decode has an 8-second timeout and each film a 40-second timeout. Before
  playback starts, `Cover.cancel()` is called so that it does not compete with playback for the only hardware decoder.
- **Posters come from Wikipedia**: Douban returns an empty array to requests from here (with the bid cookie too); iTunes
  search gave no results in Chinese or English or in any region; TMDB needs a key. Wikipedia `generator=search` +
  `prop=pageimages&pilicense=any` includes posters (non-free images, ~260×380). The search is "Chinese title, year,
  电影 (film)"; of the first 3 results it takes the one whose "title contains the film's name and has an image", or
  failing that the first one with an image (「黑鹰坠落」 matched the Taiwanese title 「黑鷹計劃」, both "Black Hawk
  Down"). Tried on the Mac with 6 films, 5 were right (《流浪地球》, "The Wandering Earth", found 《流浪地球3》, "The
  Wandering Earth 3", which has no image). Films not found are not looked up again for a week (`tg.noPoster.v1`).

### Bilingual Chinese and English interface (2026-10-18)

After the project was open-sourced, many Telegram users do not read Chinese; first a complete README.en.md was added, and
then the interface was made bilingual too.
- **How it is written**: UI text is still written in Chinese and wrapped in `T("…")` (app.js) / `tx("…")` (player / mkv /
  mp4 / tg / web — in player.js and mkv.js `T` is already the variable name for a track). The original Chinese sentence
  is the key and the English dictionary is in i18n.js; if a key is not found the Chinese is shown, so it is never blank.
  Variables use `{0}`. Logs (`R(...)`) are not translated. Static text in index.html is marked `data-i18n` and replaced
  by `I18n.apply()` at startup. `test/i18n.mjs` catches missing translations, mismatched placeholders, and Chinese
  written directly to the screen in app.js.
- **Which language**: chosen by hand (`tg.lang.v1`) → Chinese if the system language starts with zh, otherwise English.
  **A TV already in use before the upgrade is set to Chinese** (there is local watch progress / a last source): the
  user's TV does not necessarily have Chinese as its system language, and suddenly turning English after an upgrade would
  be wrong. The startup log line says which UI language, why, and what the system language is (whether
  `navigator.language` on the TV follows the system menu language has not been verified yet). The last item at the bottom
  of the source list switches it (written in the language it switches to: on the English interface it is 「中文界面」,
  "Chinese interface"), and the page reloads after switching.
- **Behaviour that follows the language**: the rule for turning subtitles on automatically became "only when the dialogue
  is not in the UI language and there are subtitles in the UI language" — on the English interface, films with Chinese
  dialogue get English subtitles automatically.
- Desktop tests: `ui-emu.mjs` runs once in Chinese and once in English (`UILANG=en`). One trip-up: an old test pressed ↓
  three times in the source list and then OK, which used to land on 「退出登录」 ("Sign out"; it only shows
  「再按一次」, "press again"). After the language item was inserted in front of it, the test switched the language halfway
  through — so the language item was moved below 「退出登录」, as the last item.
- The screenshots in README.en.md show the English interface (`UILANG=en node test/readme-shots.mjs` →
  `docs/screenshots/en-*.jpg`).
- On the TV (10-18 14:17): the system language was reported as `en-GB`, and by the 「升级前就在用」 ("in use before the
  upgrade") rule it was set to Chinese — without that rule the user's TV would have had the English interface after the
  upgrade. The user said they tried switching and it was fine, but the log has no 「界面语言 zh → en」 ("UI language
  zh → en") line, so **treat the switching step as not yet verified on the TV**.

### UI language: new foreign users got Chinese on the second launch (diagnostic logs of 2026-11-25)

- Symptom: in the November uploads, 「界面 zh（升级前就在用（保持中文），系统语言 en-GB）」 ("UI zh (in use before the
  upgrade (keeping Chinese), system language en-GB)") appeared thirty-odd times (the system language was not Chinese in
  the great majority of them), often followed closely by 「界面语言 zh → en」 ("UI language zh → en") — viewers switching
  back to English themselves at the bottom of the source list. This is the item with the widest impact: every new user
  with a non-Chinese system runs into it.
- Cause: when the bilingual UI was added on 10-18, a rule was added so that "a TV in use before the bilingual version does
  not suddenly turn English after the upgrade": if no language had been stored but there was local watch progress
  (`tg.progress.v1`) or a last source (`tg.lastSource.v1`), it was treated as an existing user, set to Chinese **and that
  was stored**. But the "follow the system language" branch never stored anything — a new user's first launch followed the
  system language (English), playing one video created watch progress, and the second launch fell into this rule.
- Fix: the rule was removed. A version with only a Chinese interface existed only for those few hours on the day of
  open-sourcing, 10-18 (the first release, 1.0.0, was 10-21 and was already bilingual); the only TVs in use before the
  bilingual version were the developer's own, and they had long since run the bilingual version and stored a value. Now:
  chosen by hand → follow the system language (Chinese if it starts with zh, otherwise English); if nothing was chosen,
  nothing is stored.
- Those already stored as zh: they cannot be told apart from a zh chosen by hand. The user decided (11-25) on a one-time
  correction — wherever zh is stored and the system language does not start with zh, **it is always changed to en**, once
  per TV (whether it has been done is recorded in `tg.lang.fix1`; a zh chosen by hand after that is kept for good).
  Someone who really did choose Chinese by hand on a non-Chinese system is changed back this one time, and only has to
  switch once more. At the moment of the change it logs `app: 界面语言：系统是 en-GB，原来存的 zh 改成 en（一次性）` ("UI
  language: the system is en-GB, the stored zh was changed to en (one-time)"), and the startup line says
  「原来存的 zh 一次性改成 en」 ("stored zh changed to en once"). The developer's own TV also has en-GB as its system
  language (see 10-18 above), so it will be changed to English once too.
- `node test/i18n.mjs` part 4: fresh install, reopening after playing a video, stored as zh, zh chosen by hand after the
  correction, en stored on a Chinese system — ten cases.
- **12-20: when the app falls back to an installed package older than 1.2.9, that package stores zh once more**
  (7YCY-SWRE, Russian system, installed package 1.2.6): a choice made in the menu is now also recorded in `tg.lang.menu`;
  if the installed package is older than 1.2.9, zh is stored, the system is not Chinese and that record is missing, the
  stored value is deleted and the app follows the system language. See "2026-12-20" in
  [updates-and-diagnostics.md](updates-and-diagnostics.md).

### Russian (2026-12-31, 1.6.0)

- Why: of the 47 TVs in the diagnostic logs whose system language is known (one count per TV, forks left out), English 24, Portuguese 6,
  **Russian 5**, Spanish 4, French 2, Arabic 2, and Chinese, Ukrainian, Hebrew and Bosnian 1 each. Russian was the largest group
  without its own language. French and Arabic were left for later (Arabic also needs a right-to-left layout). 15 of the English
  ones are in India and set to en-GB, so nothing there asks for Hindi.
- Sentences with a number are written as "Видео: 5", so no plural forms are needed. Menu names follow Telegram's Russian
  app (Избранное, Переслать, Подключить устройство).
- A TV whose system language is Russian and that has `en` stored without having picked it in the language menu
  (`tg.lang.menu`) goes to Russian: that `en` was stored when there was no Russian to choose.
- Also taught Russian: subtitle files and tracks (`ru` / `rus` / русский), film titles in Cyrillic (searched in the Russian
  Wikipedia first), dates ("28 нояб.").
- Layout: `ONLY=lang PAGES=1 node test/ui-emu.mjs` measures the settings page and "Choose sources" in all five languages.
  Doing so showed that the last lines of both had been off the screen in English, Spanish and Portuguese for some time; the
  two pages now sit higher and use smaller text in every language.

### Spanish and Portuguese (2026-11-29, 1.2.13)

- Why: of the 45 TVs in the November diagnostic logs whose system language is known, English 17, Spanish 9, Portuguese 5,
  Russian 4, Chinese 2.
- The tables: translated from the English (Spanish that works across Latin America, using tú; Brazilian Portuguese, using
  você; the keys are called OK / Atrás and OK / Voltar; menu names inside Telegram follow translations.telegram.org:
  「添加设备」 ("Add Device") is Añadir dispositivo in Spanish and Conectar Dispositivo in Portuguese). The button in the
  QR sign-in instructions was renamed by Telegram: it used to be 「关联桌面设备 / Link Desktop Device」, and now all four
  languages use something like 「添加设备 / Add Device」 (checked on translations.telegram.org on 11-29, the same on
  Android and iOS), so the Chinese and English texts were changed to match. The 「完成」 ("Done") key on the on-screen
  keyboard: Listo in Spanish, Concluído in Portuguese (what Samsung calls it in Latin American Spanish and Brazilian
  Portuguese; not seen on a TV in either language). The keys in `lang-es.js` / `lang-pt.js` match EN one to one:
  **when UI text is added, it must be added to all three tables**; part 5 of `test/i18n.mjs` checks that the keys, `{0}`,
  HTML tags and arrows are the same as in English.
- Which language: a system language starting with es / pt uses that language (like zh), anything else English. The bottom
  item of the source list became 「语言 · Language」 ("Language"; 「Idioma · Language」 on the Spanish and Portuguese
  interfaces). Pressing it opens a menu of the four languages (each written in its own language, the current one ticked,
  same style as the account page); choosing another one stores it and reloads.
- What follows the language: the "languages the viewer understands" for automatic subtitles recognise all four (language
  codes and names of audio tracks / subtitles); names of subtitle files in the group are also recognised by es / spa /
  español / latino and pt / por / pt-br / português. Dates in Spanish and Portuguese are written "28 nov".
- Layout: Spanish and Portuguese run 20–30% longer than Chinese and English. `ONLY=lang node test/ui-emu.mjs` takes
  screenshots of the home screen, source list, language menu, settings, accounts, QR sign-in page and playback menu
  (`logs/ui-es-*.png`, `ui-pt-*.png`): only the explanation at the bottom of the settings page fell off the screen, so on
  the Spanish and Portuguese interfaces the whole block is moved up and set one size smaller (`html[lang=es|pt]`) (since 1.6.0 in
  every language).

### How much has been downloaded while waiting, a slow-network hint to switch to a smaller tier, type words removed from the source list (2026-11-29, 1.2.14)

- **The text under the spinner**: when opening or buffering has been spinning for more than 3 seconds, a line below shows
  how much has been downloaded and how fast (`12 MB · 0.4 MB/s`; the speed is a smoothed value sampled once a second). If
  the last byte arrived more than 8 seconds ago and less than 10 seconds have been assembled ahead of the playhead, it
  says 「网络没有数据（N 秒），正在重试…」 ("No data from the network for N s, retrying…") instead (the player is at that
  moment reopening and reconnecting, level by level). When enough has been assembled ahead and it still does not move (the
  decoder's doing), the network is not blamed. There used to be only a spinner, and it took up to 90 seconds before the
  app said it can't play: in November 5 TVs had 「90 秒没出画面」 ("No picture after 90 seconds"), and with a slow network
  there was no way to see whether it was still downloading or stuck. The data comes from the player's `progress()` (bytes
  downloaded, how long ago the last byte arrived, how many seconds are assembled ahead).
- **Slow-network hint**: when the player really stalls (seeks do not count) it sends `state("stall", n-th time)`, and
  `"long"` if it is still stuck after 8 seconds. On the second stall after the first picture in this playback, or on
  `long`, if Telegram has a considerably smaller converted H.264 tier (more than 30% smaller than what is playing now),
  the app shows once 「网速慢：长按确认可以换成 Telegram 转好的 640x360」 ("Slow connection: hold OK to switch to
  Telegram's 640x360 version"). The quality menu is hidden behind holding OK, and people with a slow network do not know
  it is there.
- **「群 / 频道 / 私聊」 ("group / channel / private chat") removed from the source list**: the source list is 380 pixels
  wide, these words squeezed part of the name out ("Group Forwarded by …", even longer in Spanish and Portuguese), and
  they are no use for picking a source (pointed out by the user on 11-29). Only 「网页」 ("Web") stays: a web list posted
  in a group is not a Telegram chat.
- Desktop: `ONLY=slow node test/ui-emu.mjs` (two films from the fake data source: one served at 150KB/s, one that never
  gets a single byte). The README screenshots were retaken (the fake Telegram layer in `readme-shots.mjs` lacked a few
  functions that app.js had since started using, so it threw at the startup step and not one film would play; they were
  added).


### Playback speed (issue #7, 2026-12-18, 1.2.22)

- The request (issue #7): 0.5x to 2x, adjusted with the remote in the player menu, remembering the chosen speed. The same
  issue also asks for a Stremio-like home screen (a grid of large posters, films / series / recently watched separated,
  frosted-glass interface), which was not done; the reason is in the last item.
- **How it works**: the top row of the menu opened by holding OK is 「播放速度」 ("Playback speed"); left/right step
  through the values (0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, stopping at the ends), and OK closes the menu. One row rather than
  seven: the menu often already has more than ten subtitle tracks, one row takes the least space, and it is "← … →" just
  like the 「字幕时间」 ("Subtitle timing") row. It is at the top because the cursor starts on the ticked audio track /
  subtitle when the menu opens, so it is one or two presses up.
- **Remembering**: all videos share one speed (not one per video, unlike audio tracks and subtitles), one stored per
  account (`tg.rate.v1`, `Accounts.scope`), still in effect after closing and reopening the app — the issue explicitly
  asks for it to be remembered; the bilibili app keeps it only within one run (a course at 1.5x does not need setting for
  every episode), while here it survives restarts as requested. In case someone forgets they changed it: when it is not
  1x, "1.5x" is written after the time in the overlay. The player's status line every 30 seconds also includes
  「1.5 倍速」 ("1.5x speed"), so stalls in the diagnostic logs can be matched to the speed.
- **How it is set**: Telegram files (our own MSE engine) and web links (hls.js, httpSource) all use the same
  `<video id="v">`. Changing video, reopening after a seek, changing audio track and changing quality all give it a new
  src, and by the spec `playbackRate` goes back to `defaultPlaybackRate` on load, so both are set; to be safe it is
  checked again on `loadedmetadata` and `playing`, and a mismatch logs a line 「播放速度是 1x（…），设回 1.5x」 ("playback
  speed is 1x (…), set back to 1.5x"; the self-test counts these lines, to see whether the TV changes it back on its own).
  The pause step of selftest sets the speed to 0 to hold the playhead for a moment; the app does not touch 0, and when
  that step ends it restores the original speed (it used to be hard-coded to 1).
- The engine's backpressure and stall detection did not need changing: how much to accumulate is counted in seconds of the
  film (at 2x, 60 seconds ahead = 30 seconds of wall-clock time, enough both on the desktop and on the TV), and "stuck"
  looks at whether the playhead moves, which has nothing to do with speed.
- **The hint line got longer**: 「速度」 ("speed") was added to the key hints at the bottom right of the overlay, and the
  Spanish line had been nearly full already — for a paused film over an hour long, "1:23:45 / 2:00:00　0.75x　En pausa"
  on the left plus the hints on the right exceeded 1760 pixels and the hints dropped to the next line (measured on the
  desktop). The Spanish and Portuguese hints were shortened (no spaces around slashes, a shorter wording for "hold to go
  faster"); in the worst case Spanish still has 58 pixels left. The line at the bottom of the menu already wrapped to two
  lines in English, Spanish and Portuguese, so it became "←→ adjust / ajustar", while Chinese spells it out in full,
  「←→ 调速度、字幕时间」 ("←→ adjust speed, subtitle timing").
- Desktop: `ONLY=speed node test/ui-emu.mjs` (the menu row; measuring how far the playhead moves in 3 seconds; still 1.5x
  after reopening for an audio track change, after changing video and after reloading; stopping at the ends; back to 1x).
- **On the TV (reference TV, Tizen 9, the last 9 steps of `--samples`)**: with the two-hour test film, over 6 seconds,
  1.5x ran at 1.50x, 2x at 2.00x and 0.5x at 0.50x; at 2x, jumping 10 minutes ahead (to a part not downloaded yet, so
  reading was reopened) gave the first picture in 626ms, still at 2x; pausing and resuming at 0.5x stayed at 0.5x;
  another film started at 0.5x with "0.5x" in the overlay; then back to 1x. There was not a single 「播放速度是 …，设回」 ("playback
  speed is …, set back") line: this TV follows `defaultPlaybackRate` when src changes, and seeking does not change the
  speed either. Whether the sound is clear at speeds other than 1x cannot be seen from the log (Samsung's MSE does not
  count decoded bytes); in the bilibili app, MSE speed change has been in use for months on the same TV.
- **If the page freezes at a changed speed, that film goes back to 1x** (issue #9, 2026-12-20, 1.3.2): a Tizen 6.0 TV
  (HXXC-8BCE) was playing a 2.3 GB MKV (HEVC 10-bit 1080p + E-AC-3 5.1, three audio tracks) at 1.5x / 1.75x; after a few
  minutes it first stalled for a few seconds and then the whole page froze for around 10 seconds (timers did not run for
  9.5, 5.5, 11.5, 9.6 and 6.8 seconds; while frozen both SourceBuffers were busy and more than 55 seconds were still
  buffered ahead, so it was not the network). On 12-20, after four freezes the log stops at a pause, and the app was
  opened again 5 minutes later; the issue says "the TV freezes, and after a while the app crashes". The same TV never
  froze playing other films at 1–2x (AV1 + E-AC-3 stereo at 2x for 35 minutes, H.264 + HE-AAC 5.1 at 1.5x), nor playing
  this one at 1x; in the latest 84 uploads only two other TVs froze during playback, once each, both at 1x. It is not
  possible to tell whether it is HEVC 10-bit or E-AC-3 5.1 that cannot keep up at the higher speed, so the fix covers
  both: when two ticks of the player's `clockTick` are more than 5 seconds apart (the page froze) it tells the app
  (`onFreeze`, along with whether the page was in the foreground: having come back from the background or woken from
  standby during that time does not count), and if the speed is not 1x the app puts this film back to 1x
  (`freezeAtRate`), says on screen 「这部片子开 1.75x 时电视卡住了，已改回正常速度」 ("The TV froze playing this video
  at 1.75x, so it's back to normal speed"), and logs 「页面冻了 N 秒，播放速度是 1.75x：这部片子改回 1 倍」 ("page froze
  for N seconds, playback speed was 1.75x: this film goes back to 1x"). The stored speed is not touched: another film goes
  back to the stored one (logging 「播放速度回到存的 …」, "playback speed back to the stored …"), and it can still be
  raised again in the menu. Gaps over 60 seconds do not count (that is a suspend, not failing to keep up). Whether going
  back to 1x avoids the later crash has to be seen in the next log of this kind: on 12-20, after manually going down to
  1.25x it still froze once more for 6.8 seconds.
  Desktop `ONLY=speed`: the main thread is kept busy for 6.5 seconds; on the TV, one of the speed steps in `--samples`
  blocks the main thread for 6.5 seconds at 2x.
  On the TV (reference TV, Tizen 9, 12-20): it went back to 1x right after the block, the stored 2 was untouched, the
  following 5 seconds ran at 1.00x, and that log line appeared once. That run was 56/57; the one that failed was this
  step, because it read the toast too late (the toast lasts 6 seconds and was only read after measuring the speed), so
  it now reads it as soon as the speed is back to 1x. On another run the TV shut down and lost its network at 07:53, so
  that step was not reached.
- Self-test fixes made along the way: since 12-15 download.blender.org has only a .zip of the Sintel MKV (the original
  address gives 404); `sintel()` used to throw and abort the whole run, now it records one failed step and carries on, and
  the MKV is read from archive.org instead (`satplus-sintel`, the MD5 matches the official `.md5`; the README now points
  to the .zip and to this copy).
  The 「读文件头的请求挂住」 ("the request reading the file header hangs") step needs this film's moov not to be in the
  cache (the cache is shared by the whole TV and has it after one run, so on the second run what hung was the request
  reading media, and the first-picture watchdog was what took over); it now uses a new fileKey on every run.
- **The home screen redesign was not done**: a video in Telegram is a message in a group (caption + file name), with no
  data saying "this is a film / this is a series", so they cannot be told apart (what can be done is already done:
  recognising episode numbers to play the next one, and looking for film posters on Wikipedia); "recently watched" is the
  second item of the source list, 「播放记录」 ("History"); frosted glass needs real-time blur (`backdrop-filter`): it
  exists only from Chrome 76, so Tizen 5.0 / 5.5 (Chromium 63 / 69) do not have it at all, and on some TVs **CSS filters
  are expensive too**; today's blurred backgrounds are all small images stretched. The grid already has three columns
  filling the full width.

### Keys: ↓ opens the menu (the user, 2026-12-31)

- The user: left/right and up/down both seek, and the menu only comes out on a long press, which is not reasonable;
  YouTube and our own bilibili app both bring it out with the down key. Changed to ←→ seek (faster and faster while
  held, as it already was), ↓ opens the menu, ↑ only brings up the progress bar. Holding OK still opens it as before
  (for people used to it). The ↑↓ behaviour of 1 minute per press is kept only for the fast-forward / rewind keys on the
  remote. The on-screen hints, the key hints and the README were all changed to ↓ together.
- On the grid all four arrow keys are for picking a video and OK is play, so film details use holding OK (YouTube and
  bilibili do the same on cards), with a hint shown once, the first time the viewer comes back out of a video
  (`tg.filmHint.v1`). OK on the grid therefore now plays only on release, like the source list and the player.
- `ONLY=keys node test/ui-emu.mjs`.

### Continue watching, film details (2026-12-31)

- A version modified by someone else (the t-flix branch of the public fork 0hqx/telegram-tizen) was seen to have 「继续观看」
  ("Continue watching") and a details page; the user felt that "Continue watching" should be done, and that the ratings,
  synopsis and cast from the source used for posters should be brought in too.
- **Continue watching** is not stored separately: it is what in the history (which message of which chat) has been watched
  for more than 20 seconds and not finished, ordered by most recently watched. The next episode has to be looked for when
  one is finished: if the source is open, it is looked for in the grid; if it was played from search results / history /
  Continue watching, it is probably not in that list, so the chat it belongs to is paged through (`nextInChat`, at most 5
  pages); if found it is recorded, if not the series is removed. A side benefit: series played from those three kinds of
  list now also go on to the next episode when one ends (they did not before). 「拿掉」 ("Remove") only stops it being
  listed (`off`); how far it was watched is kept, and playing it again brings it back. When the
  last one is removed or finished, the app goes back to the last group instead of leaving an empty page (the user saw that
  page on the TV, 12-31).
- **The data for film details** (measured on the development machine): Wikipedia search finds the article → Wikidata gives
  director, cast, genre, release date and ratings. 黑鹰坠落 (Black Hawk Down), 让子弹飞 (Let the Bullets Fly), 流浪地球
  (The Wandering Earth) and 肖申克的救赎 (The Shawshank Redemption) — all 4 have cast, director, genre and synopsis; which
  ratings exist differs per film, and only three are recognised, IMDb, the Rotten Tomatoes percentage and Metacritic (they
  have a fixed format), with the source named. There is no Douban score; where the caption gives a Douban rating (already
  parsed before, but not shown) it goes first. Chinese names of people use Wikidata's zh-cn label, falling back to English
  where there is none. The entry for a popular film is 210 KB. **Asking repeatedly within a short time returns 429**: it
  asks only when that page is opened, asks once more after the time it is told to wait, and once stored does not ask
  again.
- **Do not match the wrong thing**: after the name matches, it must also really be a film on Wikidata (has a director /
  cast / an IMDb tt number, and is not a person), and where the year is known it must be within a year (remakes with the
  same name); series of the same name are ranked behind. For 「让子弹飞」 this step blocked both the actors' articles and
  the soundtrack that the search found. Series with episodes and anything under 40 minutes are not looked up. A web link has no length until
  it has been played once; from then on the length in the watch record is used. The title
  shown is the one in the list, not the article's (the article for 「黑鹰坠落」 is called 「黑鷹計劃」).
- If the channel wrote its own 「简介：…」 ("Synopsis: …"), that is used: the opening paragraph on Wikipedia is mostly
  about who directed it and which year it was released, and does not tell the story.
- It is stored in the `cover` table of IndexedDB (key `film:语言|片名|年份`, i.e. `film:language|title|year`): opening a
  separate table would mean raising the database version, and after an automatic update falls back to an old version the
  old code could not open it.
- Fixed along the way: when stripping quality words, `DV` and `HD` were not matched as whole words, so "Adventure" minus
  DV became "A enture", and English titles containing those letters never found a poster.

### Recently added (issue #16, 2027-01-02)

- The request: an entry at the top of the list with a mix of the recent videos of all channels. Reasonable: until now the only way to see whether anything new had arrived was to open the channels one by one.
- **How**: `TG.recent` asks `messages.searchGlobal` with an empty query, once for videos and once for files — the same thing the official apps do on the media page of their search — so it is two requests, not
  three per chat. On the reference TV the first 40 arrive in 0.3–0.5 seconds; `--recent` then asks every source for its newest videos and compares: none were missing.
- **What is listed**: only chats that are in the source list (`recentShown`): archived chats, chats that were hidden and chats the list doesn't show stay out, and hidden ones must not show through here either.
  A video forwarded to several chats is listed once, at its newest place. No music and no web links. If a page leaves fewer than 12, the next one is fetched at once, at most 5 pages.
- No total under the title: Telegram reports the total of the whole account. Like search and history it isn't remembered as the last source, and it doesn't follow pushes: opening it again refreshes it.

### Forward (issue #8, 2026-12-19)

- The request (issue #8): with a video selected on the grid, press the key with four coloured dots (the reporter says it
  is `Extra`) or the red key (`ColorF0Red`) to bring up Saved Messages and one's own groups / channels; pick one, press OK
  and it is forwarded, without reaching for the phone. This is the first time the app writes anything to Telegram (it was
  read-only before).
- **Which keys**: both the red key and Extra are registered, and the key codes are asked of the TV
  (`tizen.tvinputdevice.getKey`); on the desktop there is no tizen, so the red key is 403. The reference TV (Tizen 9)
  recognises `ColorF0Red=403 … ColorF3Blue=406` and `Extra=10253`, and both were registered. Whether the four-dot key on
  a real remote sends Extra, or first brings up a row of coloured keys and sends 403 only once red is chosen, has not been
  tried on this TV; both open the forward list. The log line says which one was pressed (「网格上按 ColorF0Red」,
  "ColorF0Red pressed on the grid" / 「Extra」), so it can be seen in logs from other people's TVs.
- **What is listed**: Saved Messages comes first, followed by those of the latest 200 chats (archived ones excluded), most
  recent first, that can be posted to — for a channel, being the creator or having the right to post; in a group,
  administrators always can, for others it looks at what they personally are banned from and what the group bans by
  default (video / file / audio, depending on which kind it is; a ban on "media" as a whole rules it out too); in
  gigagroups only administrators can post. Private chats are not listed (the issue asks for Saved Messages and groups /
  channels, and forwarding to a person by a slip of the hand is more embarrassing than into one's own group); the chat
  the film is in is not listed. The check errs on the generous side: whatever it misses Telegram will refuse, and the
  reason is explained to the viewer (no permission, slow mode, FLOOD_WAIT, forwarding restricted, message gone, no
  longer accessible); an unrecognised one is shown as is and uploaded as an incident.
- **Saved Messages is a source too (12-20)**: the source list used to leave out Saved Messages (on 10-01 the user was used
  to a group of their own), so anything forwarded there could not be seen on the TV. The user on 12-20: they do not use it
  themselves, but most people forward to Saved Messages, so it was added back. Its position follows Telegram's chat order
  (pinned ones first, the rest most recent first), and like other chats it enters the source list only if it has videos;
  its name is 「收藏夹」 ("Saved Messages") in the UI language (not the person's own name; kind is `self`), and that is
  also how the origin is labelled in search results and history; if the last source was Saved Messages and the UI language
  has been changed, the name is written in the new language at launch. After a successful forward, the next time the
  source list is opened it is fetched again (without waiting for the 20-second interval), so the first forward into Saved
  Messages shows up at once.
- **After pressing OK**: the list closes first and the toast says 「正在转发到…」 ("Forwarding to …"), then 「已转发到 X」
  ("Forwarded to X") once it succeeds, and that chat is recorded as the last one forwarded to. The auto-repeat of a held
  OK and its release must not fall through to what is underneath: on the grid it would start playing, in the player it
  would pause — OK is swallowed until it is released (`S.okSwallow`). When pressed while a film is playing, the list is
  translucent and the film keeps playing, and the overlay is hidden first (the title and progress showing through look
  messy). If the source has content protection on (the message's `noforwards`), no list pops up and the app says directly
  that forwarding is not allowed.
- **No confirmation step**: on the phone, forwarding takes two steps, choosing the chat and then pressing send; the issue
  says it should forward as soon as one is chosen and OK is pressed, so that is what it does. If it went to the wrong
  place, delete it on the phone.
- Desktop: `ONLY=fwd node test/ui-emu.mjs` (also passes with UILANG=en): the list, paging, Back to cancel, holding OK
  forwards only once and does not start playback, the cursor remembers the last one, the reason is shown when Telegram
  refuses, pressing it while a film is playing, the menu row, content protection, group names in the log wrapped in
  `Diag.priv`.
- **On the TV (reference TV, Tizen 9, `--forward`, 10 steps)**: of the 10 chats in the real account's chat list, 2 can be
  forwarded to (Saved Messages + one group), and listing took 0.4–0.7 seconds; Back to cancel forwarded nothing;
  forwarding into Saved Messages took 206–328ms and reading it back gave the same file; Saved Messages is among the
  sources (second in the chat list, called "Saved Messages" on the English interface, and asking it returned 1 video), and
  that message was deleted after the test; after pressing OK it was still on the home screen; pressing the red key while a
  film was playing put the list on top, the playhead moved 2 seconds in two seconds, and Back returned to the player.
  After Saved Messages was added on 12-20, this account's chats went from 9 to 10, and those with videos are still 5
  (Saved Messages normally has no videos in it, so the source list is unchanged).

### Picture size, and choosing what the source list shows (issue #14, 2026-12-27, 1.4.0)

- The request (issue #14, in English): first, show only chosen channels in the source list (or hide some of them), because
  on a TV shared by the family they do not want private groups and channels all laid out; second, change the picture
  format in the player (Fit / Zoom / Stretch) — the TV's own 「画面尺寸」 ("Picture Size") is greyed out inside the app,
  and the black bars above and below widescreen films and on both sides of 4:3 ones cannot be got rid of.
- **Picture size**: a row 「画面」 ("Picture size") under playback speed in the menu, ← Fit / Zoom to fill / Stretch →
  (「原样 / 放大铺满 / 拉伸」), changed with left/right like playback speed, shared by all videos, one per account
  (`Store.fit()`). Zoom to fill lays out the `<video>` box larger than the screen in the film's own aspect ratio, centred
  (1920x816 at 21:9 → 2541x1080, cropping 310 on each side; 4:3 → 1920x1440, cropping 180 at the top and bottom each),
  with `object-fit: fill`; Stretch is the whole screen with `object-fit: fill`. The layout is redone on `loadedmetadata`
  and `resize`. It uses the box rather than `object-fit: cover`: in the douyin project, changing the box and `fill` were
  both measured to work on a Samsung TV (the position of the hardware video layer is sent to the player when the
  compositor draws the video layer); cover and `transform: scale` have not been looked at on a TV.
  Subtitles do not move with it: text subtitles are at the bottom of the screen anyway; PGS is drawn on a full-screen
  canvas and would be cropped if it were enlarged too.
- **Choosing what the source list shows**: the first item in Settings, 「来源栏显示哪些…」 ("Choose sources…"), followed
  by how many are hidden / that only so many are shown. Inside is a checklist: the first row is
  「以后新出现的群和频道：显示 / 不显示」 ("New groups and channels: show / hide"), and below it are the chats with videos
  and the web lists posted in groups that are shown, with the kind on the right (group / channel / private chat / web).
  How it is stored (`Store.srcShow()`): in mode `hide`, ids are the hidden ones; in mode `only`, ids are the shown ones;
  changing "New groups and channels" switches to the other way of recording based on the current ticks, and the ticks do
  not change. It applies only to this TV, one per account; nothing changes on the phone.
  Anything unticked: is not in the source list; search results and history entries that come from it are not listed; it is
  not in the forward list (Saved Messages is identified by the person's own user ID); web lists posted inside it are not
  listed either. If the last source is hidden at launch, the first shown chat is opened; if the source being viewed is
  hidden, closing the checklist switches to the first shown chat (a web list is not opened first: some need signing in);
  if everything is hidden, the grid says where to go to tick some. The log records only counts
  (「来源栏显示哪些：只显示打了勾的 1 个（能管的 5 个）」, "what the source list shows: only the 1 ticked (5 can be
  managed)"), not names.
- This is for tidying up the interface on a shared TV, it is not encryption: everything is still there on the phone and in
  Telegram's other clients.
- **On the TV (reference TV, Tizen 9, `--fit`, 12-27, nobody in front of the TV, it ran by itself after waiting 15 minutes
  for the OK key)**: two test films kept playing in all five picture modes with no decode errors, and the boxes were the
  same as on the desktop (21:9 zoomed -310,0,2541,1080; 4:3 zoomed 0,-180,1920,1440); 「来源栏显示哪些」 ("Choose what
  the source list shows") opens from the first item in Settings (7 rows on the real account), and two presses of Back
  return to the home screen.
  **Nobody has yet seen whether it looks right**: whether the hardware video layer accepts a box larger than the screen
  cannot be seen from the log. `--fit` also alternates two other approaches, `object-fit: cover` and `transform: scale`
  (「放大 B / C」, "Zoom B / C", `S.zoomHow`, for the self-test only); if the box approach is wrong, see which of them is
  right and change `applyFit`.
- Desktop: `ONLY=fit`, `ONLY=show node test/ui-emu.mjs` (also pass with UILANG=en). Test films `test/media/ui/wide.mp4`,
  `four3.mp4`: a coloured band on each of the four edges (left red, right blue, top green, bottom yellow) and a circle in
  the middle; with Zoom to fill the circle is still round and one pair of bands is cropped off, with Stretch the circle
  becomes an ellipse.

### PIN, and leaving no trace normally (issue #14 follow-up, 2026-12-27, 1.4.1)

- After 1.4.0 went out the user pointed out: it only hides, anyone can go into Settings and tick things back; switching
  accounts has no barrier either; and to watch something themselves they have to go into Settings to tick it and untick it
  again afterwards. Thinking from how it is actually used (the living-room TV is signed in to my account, the family
  should normally see only the family channels, and I occasionally watch other groups): it needs a PIN, and it needs a way
  to bring things out temporarily.
- The first version put an item 「藏起来的（N 个）」 ("Hidden (N)") at the bottom of the source list and marked the ones
  brought out 「已藏」 ("hidden"). The user: that is like putting up a sign saying "no silver buried here" — it should
  only show itself once the PIN has been entered. Now: the source list normally shows nothing at all; with a PIN set, the
  item in Settings does not say how many are hidden either; and when everything is hidden, the empty grid says only
  「来源栏里没有要显示的群和频道」 ("There are no groups or channels to show").
- **Bringing them out**: Settings → 「来源栏显示哪些」 ("Choose what the source list shows"; with a PIN set, enter it first) →
  the first row 「显示藏起来的，直到退出应用」 ("Show hidden until I quit the app"; the row exists only if something is hidden, and the
  cursor is on it when the page opens) → this page and Settings close, back to the source list, with the cursor on the
  first of the ones brought out. They carry no mark. Only then does the source list have one more item at the bottom,
  「锁上」 ("Lock"; without a PIN it is called 「收起藏起来的」, "Hide them again").
- **Putting them away** (`relock`): when the app goes to the background (`visibilitychange`; TV standby and switching to
  another app both count), quits, "Lock" is pressed, or the first row of the checklist is pressed again. When putting them
  away: the PIN already entered is no longer valid; if what is playing (video or music) is from a hidden group, it is
  closed; an open checklist, forward list or PIN keypad is closed; if the grid is on a hidden source, it switches to the
  first shown chat.
- **PIN**: 4 digits, on a 3×4 on-screen keypad (arrow keys + OK; most Samsung remotes have no number keys), and number
  keys can be pressed directly where they exist (0–9 are registered). Setting it asks for it twice. What is stored is a
  salt + a hash made by 2000 rounds of FNV-1a (not the plain text; a 4-digit number could never stop someone with a
  computer anyway). 5 wrong tries in a row lock it for 1 minute (stored locally, so it is still locked after reopening the
  app).
  What asks for the PIN: entering "Choose what the source list shows", and signing out of this account (otherwise anyone
  could sign it out). Once entered correctly it is not asked again until things are put away. Switching accounts does not
  ask: what the PIN protects is the hidden groups, and what is not hidden was meant for everyone to see.
- **Forgotten PIN**: Accounts → Add an account, scan the QR code with this same person's account (which needs their phone)
  → it takes the 「这个账号已经在这台电视上了」 ("This account is already on this TV") path, and removes their PIN along the way. When
  signing out of an account, or when a different person scans the code (`reassign`), the PIN and the source-list ticks
  are deleted together with that person's local records (`PERSONAL`).
- The log records only counts and actions (brought out / put away (why) / which wrong try it was), not names and not the
  PIN. Text inside 「」 in the log is masked as a name, so do not write actions inside 「」.
- Desktop: `ONLY=pin node test/ui-emu.mjs` (it adds an account, so it only runs on its own; also passes with UILANG=en):
  nothing visible normally; without a PIN, bringing out / putting away directly; setting a PIN (on-screen keypad + number
  keys, no plain text stored); the item in Settings gives no count; going to the background puts things away; one wrong
  try and then the right one; a hidden film that is playing is closed when going to the background; "Lock"; entering the
  checklist and signing out ask for the PIN; locked after 5 wrong tries; adding an account by scanning with the person's
  own account removes the PIN; no names or PIN in the log.

### Unticked sources tick themselves again, and hiding directly in the source list (issue #14 follow-up, 2026-12-27, 1.4.3)

- The reporter (on both 1.4.0 and 1.4.1): of the groups and channels they unticked, after a while a few are ticked again
  by themselves and back in the source list. The diagnostic logs have no uploads from 1.4.x, so this was found from the
  code:
  - **Changing 「以后新出现的」 ("New groups and channels") rewrote the list only from what was listed at that moment**
    (`setShowMode`): 1.4.0–1.4.2 stored a single `ids` table (the unticked ones in mode "hide", the ticked ones in
    "only"), and changing the mode recomputed it from what was in the checklist at that moment. Those not in the table
    then (not among the latest 40 chats, or not yet asked and found to have videos) **lost their untick**: after two
    changes, hide → only → hide, they were ticked the next time they came back into the table. The first reply on #14
    happened to tell the reporter to change exactly this row.
  - **Holding the press that enters this page for too long**: OK acted on keydown, and a held remote key auto-repeats —
    pressing OK on the first item in Settings to come in, the repeats landed on the first row of the checklist: in 1.4.0
    that was "New groups and channels" (silently changing the mode, so the ticks were lost as above), in 1.4.1 it was
    「显示藏起来的」 ("Show hidden"; everything brought out and this page closed). Holding OK too long on any row also kept
    ticking / unticking it.
  - Local storage full, so the write fails (`Store.write` says nothing): it looks changed this time and goes back after
    reopening the app. Not likely: on 12-27 the startup line of the living-room TV (running the installed package, no
    downloaded update bundle) was 「本地存储 64K 字、23 项，最大的 tg.diag.ring 51K」 ("local storage 64K characters, 23
    items, the largest tg.diag.ring 51K"); a TV that has auto-updated has one more update bundle of about 1 million
    characters, still far from Chromium's roughly 5M characters per origin. Not ruled out completely: look again when that
    "local storage" line turns up in other people's logs.
- **The fix**:
  - Each chat is recorded separately (`tg.srcShow.v1` gains `keep` / `hid`; only those in neither follow the mode); when
    the mode changes, the listed ones are first recorded as individually chosen in their current state, and **anything
    individually chosen is never touched again**. The old format is read in and split into keep or hid according to the
    mode; writing still includes an `ids` as before (keep or hid according to the mode), so an older version still
    understands it after a fallback.
  - In the settings page, the checklist and the source list's small menu, once OK has been pressed, **no OK counts until
    it is released** (`S.okSwallow`, as the forward list already did).
  - After saving, it is read back and compared; if it does not match: the app says
    「电视的存储空间满了，这个改动没存下来」 ("The TV's storage is full, so this change wasn't saved") and uploads it as an
    incident (with how much local storage is used). At startup it logs a line 「本地存储 NK 字、N 项，最大的 …」 ("local
    storage NK characters, N items, the largest …").
- **Holding OK in the source list** (the reporter's suggestion: hiding without going into Settings): on groups, channels
  and web lists, OK opens only on release; holding it for 650ms opens a small menu, 「在来源栏里藏起来」 ("Hide from the
  source list"); OK hides it (no PIN needed: it only ever makes less visible) and the app says where to put it back; Back
  cancels. While hidden ones are brought out, holding OK on a hidden one gives 「放回来源栏」 ("Show in the source list
  again"). The menu pops up while the key is held, so **the auto-repeat of that same press must not land on the menu
  either** (in the first version it was hidden as soon as OK was held; the desktop test caught it): when the menu pops up,
  OK is swallowed until release.
  Search, History, Accounts and Settings still act on key press as before.
- The reporter finds the PIN a little complicated and leaves it to us whether to keep it: the PIN is optional, and without
  one it is just the two steps "hide / bring out", so it stays as it is.
- On the TV (12-27): all 7 steps of `--diag` passed (pressing OK and moving up and down in the settings page; the row
  numbers after the first row, 「来源栏显示哪些」, had been off since 1.4.0 and were fixed this time; OK became a tap,
  since the next press only counts after release). Nobody has yet tried holding OK on a real remote to open the small menu
  (same as holding OK in the player, to be verified).
- A full run of `node test/ui-emu.mjs` (without ONLY) already had more than ten ✗ on 1.4.2 (Web Audio for music, freezing
  at changed speed, the picture stopping, several 「日志有…那一行」 ("the log has the … line") checks): each segment passes
  when run on its own; it is the state left by earlier segments, and the log ring having filled up, in a full run, and has
  nothing to do with this change (a comparison run with the 1.4.2 code was exactly the same).
- Tests: `ONLY=hide node test/ui-emu.mjs` (14 items: the old format is read in; changing the mode twice while a chat is
  not in the table, and it is still hidden when it comes back; holding OK to enter this page does not toggle the first
  row; holding on a row toggles it only once; a failed save is explained; the local storage line at startup; holding
  opens the menu, release does not open the source, Back cancels, OK hides it; a short press still opens as before).

### The open source follows changes (issue #15, 2026-12-27)

- issue #15 (EaruvaTeja): when videos are posted to or deleted from a group, the TV does not change until the app is
  reopened or the viewer switches to another source and back; they want a "refresh this group" menu. In fact pressing OK
  once more on the current source in the source list reopens it, and OK on an empty grid refreshes too — but in actual use
  they have just forwarded something on the phone, pick up the remote and want to see it, and should not also have to know
  where to press. So it follows by itself, with no menu added.
- **Telegram was already pushing**: when mtcute's main connection comes up it calls `updates.getState` once
  (`onConnectionUsable` in `core/network/session-connection.js`), and from then on this session receives the account's new
  messages and deletions; the background thread passes them on unchanged to the main thread
  (`TelegramWorkerPort.onServerUpdate`, message type `server_update`). Up to 1.4.1 they had been arriving all along with
  nobody listening. mtcute's updates loop is not started (`startUpdatesLoop`: it has to track pts and make up gaps with
  getDifference, with many requests and frequent writes to the session database; it is only switched on by
  `notifyLoggedIn` at the moment of QR sign-in, and not after the app is reopened). **The shell does not need replacing**
  (mtcute was not touched).
- **`pushed` in tg.js**: unpacks `updates` / `updatesCombined` / `updateShort` and looks at `updateNewMessage` /
  `updateNewChannelMessage` (counting only what would appear in the grid: videos that are not round videos, GIFs or
  stickers; audio that is not a voice message; files whose extension / type looks like video; text without other media
  that contains a recognised web link), `updateShortMessage` / `updateShortChatMessage` (text only, only links count),
  `updateDeleteMessages` (does not say which chat: message IDs in private chats, small groups and Saved Messages do not
  repeat within the whole account), `updateDeleteChannelMessages`, and `updateChannelTooLong` / `updatesTooLong` (a
  stretch is missing). Chat IDs use mtcute's marked form (channel = -1000000000000 - id). Group chatter, stickers and
  pictures trigger nothing. It is attached once for each client (including the new one from `remake()` after a
  connection becomes invalid); the first push logs a line 「收到第一条 Telegram 推送」 ("received the first Telegram push").
- **`onLive` in app.js**: handles only the open source (search results, history and web lists do not follow).
  New arrivals: wait 1.5 seconds to collect a burst of pushes, fetch the first page (`TG.videos` + `TG.links`, the same as
  opening a source), insert what the grid does not have by time, keep the cursor on the video it was on, and say
  「这里新来了 N 个」 ("N new here"); at most one fetch every 8 seconds for the same source. Deletions: removed straight from
  the grid, nothing is fetched; if the one under the cursor was deleted, the cursor lands on the next one in the same
  position.
  **When not on the home screen, it is noted down first** (a film playing, Settings or the forward list open) and done on
  returning to the home screen: changing the grid while a film plays would matter, because leaving playback and finding
  the next episode both use the grid.
- **Making up for pushes that did not arrive**: coming back from another app reopens everything (it always did); on each
  round of the source list (once every 20 seconds while it is open, once every 5 minutes while on the home screen), if the
  last message (`top`) of the open chat has changed, the first page is fetched once too — Telegram does not necessarily
  push for large channels, and the connection may have become invalid after a long time in the background. Groups with a
  lot of chatter will be fetched a few more times this way, at most at the pace of the source list.
  Fetching the first page only adds new arrivals and does not infer who was deleted (the boundary of a first page merged
  from three streams is not exact, see `merged` in tg.js, so it would delete wrongly).
- Log: 「来源「…」新来了 N 个（推送说新来了 / 推送缺了一段 / 来源栏刷新时看到最后一条消息变了，取第一页 Nms）」 ("source
  "…": N new (the push said so / a stretch of pushes is missing / the source list refresh saw the last message change,
  first page fetched in Nms)"), 「…跟着取了一次，没有新的」 ("… fetched once to follow, nothing new"),
  「…里删了 N 个（Telegram 推过来的），从网格拿掉」 ("N deleted in … (pushed by Telegram), removed from the grid").
- Tests: `node test/push.mjs` (the real tg.js in a vm, 27 kinds of raw push: which chat, which messages, whether it
  counts); `ONLY=live node test/ui-emu.mjs` (14 items: waiting for a burst to finish, one fetch per burst, other chats
  ignored, deletion, the one under the cursor deleted, not touching the grid while a film plays and fetching after leaving
  it, a missing stretch, relying on the source list when no push came, search results not following).
- **On the TV** (12-27, UE65CU7090, Tizen 9): `--live` forwards a video into Saved Messages scheduled 30 seconds ahead
  (when the TV itself forwards or deletes, Telegram only says so in the reply to the request and does not push it to
  itself; a scheduled message is sent by Telegram when it is due and pushed to all sessions, just like a forward from
  the phone): after 33 seconds the grid had this one more, with the toast "1 new here", and 1 push had arrived in that
  time (`updates`); after deleting it nothing was pushed within 5 seconds (deleted by itself, as expected), and feeding
  in an `updateDeleteMessages` removed it from the grid. All 6 steps passed.
  **Not seen yet**: a real deletion push received on the TV after deleting on the phone; whether new videos posted by
  others in a large channel are pushed (the log tells them apart: 「新来了 N 个（推送说新来了」, "N new (the push said
  so" / 「（来源栏刷新时…」, "(when the source list refreshed …").
