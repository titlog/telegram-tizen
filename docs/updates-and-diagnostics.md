# Auto-update and diagnostic logs (boot.js, update.js, diag.js)

> This is a topic document that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now;
> below them are the background and measurements, kept as they were at the
> time, with the dates of those days.

## Conclusions

- Signed update bundles take effect at the next launch; **on waking after half an hour or more asleep, while on the home
  page (or when leaving playback back to the home page), it reloads and switches once the network is up** (1.2.18; from
  1.2.19 it waits for the network first, see the last section); one that doesn't reach the home page is marked bad and
  it falls back to the installed package. **mtcute and hls.js are not shipped with updates**: changing them means a new
  shell, so `SHELL` goes up by one (the exception when only the build target or missing APIs change: change the current
  SHELL's fingerprint in `update/shell.json`). New scripts are added to `SCRIPTS` in boot.js.
- Diagnostic logs are sent on an incident or manually; **names, titles, addresses and IDs always go through
  `Diag.priv()`**, checked by diag-verify. Self-test builds and desktop browsers don't send; this development machine
  has `TG_DIAG_TO=off`.
- The steps for releasing a version are in CLAUDE.md.

### Auto-update and diagnostic logs (2026-10-21, requested by the user, copied from douyin / bilibili)

It is the same code as in those two apps (the full story is in bilibili's `docs/自动更新.md` and
`docs/调试与日志.md`): the signed `update/manifest.json` is fetched from master, the update bundle by tag; on
download the ECDSA signature and sha256 are verified, it is stored in localStorage, and **takes effect at the next
launch**; an update bundle that doesn't reach the home page is marked bad at the next start and the app falls back to
the installed package. On an incident (or manually) the diagnostic log sends the most recent 600 lines to the receiving
end on the bilibili side (`server/diag-worker.mjs`, shared by the three apps, separated by `app`). **What didn't get
through is sent once more one minute after the next start** (10-25, 1.1.7, as in bilibili 1.4.6: the receiving end
returned 404 for eight hours, and everything from that time was lost): if the most recent upload record line is 「没传上」
("not sent"), the ring is sent once more with the reason 「补传：…」 ("late upload: …"); lines written by older versions are
recognised too; 400 / 413 are not sent again; it counts toward the 12 per day and does not take up the three-minute
interval. The measurement on the TV is on the bilibili side.

**What is different about auto-update here:**
- **mtcute (`js/tg.bundle.js`, 2.8MB) and hls.js (`js/vendor/hls.min.js`, 600KB) are not shipped with updates**; the
  ones in the installed package are always used (`PACKAGED` in `tools/update-lib.mjs`, `sites.local.js` too). Storing
  everything in localStorage would take 7–8MB (UTF-16), and the quota on the TV has not been measured; our own code is
  only ~420KB. When boot.js runs an update bundle, scripts that are not in it are still written as `js/<name>` and read
  from the installed package. **So changing mtcute (`build/`) or hls.js means changing the shell: `SHELL` in boot.js
  goes up by one**, and TVs with an older SHELL skip that version and have to reinstall. `update/shell.json` records the
  fingerprints of these two at the release of each SHELL, and both `update-release` and `update-verify` check them. The
  exception is only changing the build target or adding APIs that old engines lack (1.1.3): for a TV with an old shell
  that receives the update bundle nothing has changed, so it does not go up, and the current SHELL's fingerprint in
  `shell.json` is changed to the new one. 1.2.20's fix, before bundling, of the bug in the `Deque` of mtcute's
  dependencies (`build/fix-deps.mjs`, see [playback-engine.md](playback-engine.md) "2026-12-09") is also this kind of
  exception: the interface is unchanged, and the tg.js that comes with the update avoids that bug by itself and is right
  on old installed packages too.
- The key is our own: private key `~/.telegram-tizen-update-key.pem`, passphrase `~/.telegram-tizen-update-password`
  (both 600, both outside the repo), public key fingerprint `5ee2:90e1:9906:fe44:adf7:60f7:8988:4173`. Not shared with
  bilibili or douyin. If it is lost, everyone has to reinstall; if it leaks, anyone can push code to the TVs that have
  the app installed, and this app has a signed-in Telegram session open.
- It is not "CSP mode" (config.xml deliberately has neither allow-navigation nor a CSP), and `blob:` scripts run as
  usual; if a CSP is ever added, script-src and style-src need `blob:` (checked by update-verify).
- Startup check: `Boot.ok()` only when all scripts have run and there has been no `window.onerror` for two seconds after
  that (counted by `Log.errors()`). It doesn't wait for Telegram to connect: being offline is not broken code.
- The first time a newly downloaded version runs it shows 「已更新到 x.y.z」 ("Updated to x.y.z"); the settings page (「设置」
  ("Settings") in the source list) says which version is running and whether one has been downloaded, and can 「检查更新」
  ("Check for updates").

**What is different about diagnostic logs here:**
- **Group names, film titles, file names, subtitle file names, names of audio / subtitle tracks in a video, search
  terms, web page addresses and host names, account names, Telegram user IDs and website account numbers put into the
  log always go through `Diag.priv()`**. `diag-verify` checks the arguments of `R` / `Log.report` / `Diag.incident` in
  the source, and guards `.title`, `.fileName`, `.query`, `.url`, `.hostname`, `.userId`, `.label`, account names,
  `ps.info`, `host(`, and the UI's `audioLabel(` / `subLabel(` (the log uses `audioLog` / `subLog` / `.logLabel`, whose
  names are already wrapped: track names are written by the uploader, and on 12-08 one log carried out an @username).
  `scrub()` is the safety net: everything inside 「」 is taken for a name (this project's habit when writing logs), any
  `http(s)://` and `tg://`, `id=<number>`, 「账号编号 …」 ("account number …"), and hexadecimal of 32 characters or more (the
  API Hash).
- An incident = `Diag.incident`: can't connect to Telegram, can't read the videos of a source / a web list, a search
  error, can't play, a subtitle file can't be read / downloaded, a startup error, a js error, the API ID that came with
  the package was rejected, an update bundle was marked bad. A wrong API ID entered on the TV doesn't count (that is
  this one TV's business).
- The switch, the manual upload and this TV's code are on the settings page. **Builds installed from source send too**
  (2026-10-23, as in bilibili 1.4.1: when someone else's source build had an incident, not one line reached us);
  self-test builds don't send, `TG_DIAG_TO=off` doesn't send (**written in `~/.telegram-tizen.conf` on this development
  machine**; must be added again on another computer), `TG_DIAG_TO=<address>` sends there, and `--diag` without an
  address (or with off) sends to :8096 on this computer (:8097 is the collector here).
- In desktop tests (`ui-emu` / `readme-shots` / `apikey`) the receiving end (its address read from diag.js) and GitHub /
  jsDelivr are all blocked, so tests send nothing online. Safety net: **`diag.js` in a desktop browser (no Tizen in the
  UA) never sends** (2026-10-23: douyin's desktop test bench did not block it and sent up two that looked like a real
  TV's).

**Tested (same day):** `update-verify` and `diag-verify` pass completely (diag-verify caught all 6 places broken on
purpose); `ui-emu` passes completely (with the settings page section added; once 「设置」 ("Settings") was added at the
bottom of the source list, the old test that went to 「账号」 ("Account") by position landed on Settings — changed to find
it by its text); `--diag` on the TV passes all 7 steps, and reading back what was uploaded, account name, user ID and
group names are all 「…」. Auto-update on the TV (a development build labelled 1.0.0, with the update source pointing at
an update bundle labelled 1.0.1 on this computer): the previous build's query to GitHub gave 404 and recorded a failure,
so this one only checked after the 15-minute backoff (the rule is right, so it was not changed for the test) →
`已下载 1.0.1，下次打开生效（420KB …，145ms）` ("downloaded 1.0.1, takes effect at the next launch"); reinstalling restarts it →
`这次跑的是更新 1.0.1（安装包 1.0.0）` ("this run uses update 1.0.1 (installed package 1.0.0)"), mtcute read from the installed
package, connected to Telegram, the account matched, home page in 2.4 seconds; opened again it is still 1.0.1
(`Boot.ok()` had cleared booting); 1.1.0 installed back → `下载过的 1.0.1 不比安装包 1.1.0 新，删掉了` ("the downloaded 1.0.1 is no
newer than the installed package 1.1.0, deleted").

#### Releasing a version

1. Change the version number in `app/config.xml` and `PACKAGED_FALLBACK` in `app/js/boot.js` (they must match, checked
   by update-verify), and commit. If mtcute / hls.js changed, `SHELL` goes up by one (anything under `build/` counts,
   including the bundling parameters in `bundle.sh` and `compat.js`; for the exception of only changing the build target
   or adding missing APIs, see above).
2. `node tools/update-release.mjs` (takes `git archive HEAD`, refuses if `app/` or `build/` has uncommitted changes),
   `git add update && git commit -m "Update bundle x.y.z" && git tag vx.y.z && git push origin master vx.y.z` — the tag
   must be pushed together with it: the manifest is fetched from master, the bundle from the tag.
3. `zsh tools/release.sh` produces the wgt, then `gh release create`, with the notes in both Chinese and English.
4. TVs with 1.1.0 or later installed update by themselves.
5. Nothing to do for Apps2Samsung's community catalogue (the installation method the README recommends): every day it
   fetches the new wgt from `releases/latest` by itself (`packages/titlog__telegram-tizen.json` in
   `Apps2Samsung/tizen-community-packages`, picking the asset by `telegram-tizen-.*[.]wgt$`), so the wgt must always be
   named `telegram-tizen-<version>.wgt`.

## An interrupted start is no longer marked bad; a nearly empty log is not sent manually (2026-11-14, 1.2.8)

- **booting is recorded as "version#count"** (as in bilibili-tizen 1.5.1): a failure that this start saw itself (the
  `error` listener attached by boot.js: a js error during startup; app.js sees an error at two seconds and calls
  `Boot.fail()`) is recorded as `version#!`, and next time it is marked bad on the spot as before; one that vanished
  without saying anything (no error, `Boot.ok()` not called, the TV was turned off, the app was closed) gets another
  try, with the log line `update: …启动没走到首页就没了（没出错，多半是被打断），再试一次` ("the start vanished before reaching the home page (no
  error, probably interrupted), trying once more"), not counted as an incident; only two in a row are marked bad.
  Origin: on the bilibili side, on 11-07 and 11-14, two TVs had started the same version normally many times, and then
  one start that left not a single log line marked it bad and fell back to the old installed package until the next
  version; here, on 11-08, a Brazilian Tizen 9 (installed package 1.1.2) lost 1.1.5 the same way. **This is in boot.js
  and is not shipped with update bundles**: only TVs with an installed package from 1.2.8 on behave this way (a bare
  version number was written by an old boot.js, and the new one counts it as one). `update-verify` checks every state.
- **A manual upload needs something in the log**: fewer than 5 lines are not sent, and that row says
  「日志里还没什么东西：用一会儿、遇到问题之后再传」 ("the log is still almost empty: use the app for a while, and send it after something goes
  wrong"). While the log is off nothing is recorded, and right after switching it on the ring only holds 「诊断日志=开」
  ("diagnostic log = on") — a manual upload on 11-02 had only that line (on the douyin side four out of ten). Checked by
  `diag-verify`.

## After an incident, this session's check moves forward to 3 seconds later (2026-11-28, 1.2.12)

A Tizen 9 TV (Colombia) showed 「读不到来源里的视频：IDB transaction was aborted」 ("can't read the videos in the source: …") at
every launch from 11-24 on (the session database hit a unique index, the one 1.2.11 fixed, see
[accounts.md](accounts.md)), with 0 videos on the home page. 1.2.10 came out on 11-25 and 1.2.11 on 11-27, and on 11-28
it was still running the installed package 1.2.9: updates were only checked one minute after launch, and probably each
time the viewer saw the empty home page and exited before the check's turn came (the log was sent at the moment of the
incident, so how long it stayed open after that can't be seen). The TV that most needed the fixed version was the least
able to get it.

Now, when app.js meets 「启动出错」 ("Something went wrong while starting") or 「读不到来源里的视频」 ("can't read the videos in the
source") it calls `Update.soon(reason)`: if this session's first check hasn't run yet, it moves forward to 3 seconds
later, with one log line `启动出错：这次开机的检查提前到 3 秒后` ("startup error: this session's check moves forward to 3 seconds
later"). It moves forward only once per session; if the check has already run there is no extra one (the next is after
six hours as usual); if it is called before `init`, `init` directly schedules 3 seconds. What is downloaded still
**takes effect at the next launch**. `update-verify` checks these on a fake clock. This TV itself first has to last one
minute once (or reinstall) and get 1.2.12 before it has this.

## Switching to the downloaded version on wake (2026-12-01, 1.2.18, all three apps together)

A downloaded version used to take effect only at the next launch, but Tizen mostly suspends rather than relaunches: on
11-30 a British Tizen 5.0 TV with bilibili-tizen had downloaded 1.6.2 at 18:11 on 11-29, woke after 23 hours suspended
(`离开了 83360 秒` ("away for 83360 seconds")), and ran 1.6.0 the whole evening, without a single start in between. The
update.js here is the same set and behaves the same.

- update.js recognises a wake by itself: the page is hidden and comes back (visibilitychange), or the heartbeat stops
  (timers don't run while suspended, and some TVs send no visibilitychange when suspending — following bilibili's
  `wokeUp`, both routes are needed); less than a minute doesn't count, and if both routes arrive for the same wake it
  counts once. `Update.onWake(fn)` tells app.js how long it was away.
- **Away for half an hour or more** (`Update.RELOAD_AWAY`) and there is a downloaded version (`Update.pending()`: newer
  than the one running, known to the shell, not marked bad — the same conditions boot.js uses to choose the code) →
  `Update.applyNow(reason)`: log `update: 醒来（离开了 N 分钟）：重新加载页面，换上下好的 X（正在跑 Y）` ("woke up (away for N minutes): reloading
  the page, switching to the downloaded X (running Y)"), reload one second later (to let the requests just sent finish),
  after which boot.js chooses the code by the startup rules, and after the switch it shows 「已更新到 X」 ("Updated to X") as
  usual.
- app.js picks the moment: on the home page it switches at once (a wake refreshes the sources anyway); while a video
  plays → it is owed, and is done the moment `finishPlayback` returns to the home page; with search results or history
  open on the home page (a launch can't come back to them, `setLastSource` doesn't record them) and on other screens
  (QR, entering the API, account, search box, music…) it doesn't switch, and waits for the next wake or launch.
- Tested: five items in `update-verify` (which one `pending()` accepts); `ONLY=wake node test/ui-emu.mjs` (`pending` /
  `applyNow` replaced with recording versions, to see the moment app.js picks: on the home page no switch at 5 minutes,
  a switch at 31 minutes; waking while a video plays doesn't switch and the video continues, returning to the home page
  switches; with search results open it doesn't switch, nor after playing a video from the search results and going
  back); the reload itself is the same code as douyin's copy, and douyin-tizen's `tools/update-e2e.mjs` really goes
  through it on the desktop. On the TV `TG_UPDATE_MANIFEST=… zsh tools/deploy.sh --wakeupdate`: reaches the home page,
  finds the test version 1.2.17.1, with the threshold temporarily lowered to one minute, `tizen run` opens another app
  for 78 seconds and then this one again (the same process, a resume and not a relaunch) → `醒来：离开了 78 秒` ("woke up: away
  for 78 seconds") → reloads, runs 1.2.17.1, back on the home page.

### Waiting for the network first (2026-12-01, 1.2.19)

In the first few seconds after a wake the network is often not back yet (bilibili-tizen measured 6–20 seconds), and if
it reloads at that moment the new page itself can't load. `Update.applyWhenOnline(reason, opts)` replaces `applyNow`:

- First it asks the update source once (the manifest address with `?online=…`, 4-second timeout), and if there is no
  answer it asks again every 2 seconds; once there is an answer (any status code counts) it reloads one second later,
  log `update: 醒来（离开了 N 分钟）：网络通了（2.3 秒，问了 2 次），重新加载页面，换上下好的 X（正在跑 Y）` ("woke up (away for N minutes): the network is up
  (2.3 seconds, asked 2 times), reloading the page, switching to the downloaded X (running Y)").
- It doesn't switch this time: still no network after 40 seconds; the viewer pressed a key while it waited (only those
  after `grace` milliseconds count; at the moment of leaving playback that is 3 seconds, so the Back press itself
  doesn't count); `opts.ok()` turns false (app.js: left the home page, or search results or history are open on it). Log
  `…：<原因>，下好的 X 这次不换` ("…: <reason>, not switching to the downloaded X this time"); `opts.gaveUp` makes app.js record it
  as owed, and it goes through this again the next time `finishPlayback` returns to the home page.
- Tested: `update-verify` as before; `ONLY=wake node test/ui-emu.mjs` (with a recording `applyWhenOnline`, to see the
  `ok` / `gaveUp` app.js passes); the waiting for the network itself is the same code as in douyin's copy, and
  douyin-tizen's `update-e2e` went through it on the desktop with the network cut (no reload while cut, reload only once
  the network is back; a key press while waiting means no switch this time). On the TV with `--wakeupdate`, at the
  moment of switching back the local update source held its answer and gave it 14 seconds later (12-01): `醒来：离开了 78 秒`
  ("woke up: away for 78 seconds") → `网络通了（17.5 秒，问了 4 次），重新加载页面，换上下好的 1.2.18.2` ("the network is up (17.5 seconds,
  asked 4 times), reloading the page, switching to the downloaded 1.2.18.2") → it runs 1.2.18.2, back on the home page.

## New things in the log (2026-12-13, 1.2.21)

- **The reload after a main-DC download got stuck is not treated as an incident**: `Store.setReopen(k, why, soft)`;
  after the reload `reopenAfterBroken` sees soft and only logs one line 「上次是主 DC 的下载卡住了才重新加载的（…）」 ("the last reload was
  because a main-DC download got stuck (…)"), without sending (when the client is really broken it is sent as before). →
  docs/playback-engine.md, the section of the same day.
- **Scene fields**: the status line, 「卡了 20 秒」 ("stuck for 20 seconds"), 「不再试了」 ("not trying again"), 「90 秒没出画面」 ("no
  picture after 90 seconds"), and the player's error lines end with
  「计时器两跳最长隔 N s（冻过 K 次），页面 visible / hidden， SourceBuffer 空闲 / video 在忙」 ("longest gap between two timer ticks N s
  (frozen K times), page visible / hidden, SourceBuffer idle / video busy"); when the timer is 5 seconds or more apart
  it logs 「计时器 N 秒没跑（…）：这段不算卡住、不算没字节」 ("the timer didn't run for N seconds (…): this stretch counts neither as stuck nor
  as no bytes") (at most three lines per session). These tell "the page was frozen / the timer was slowed down" apart
  from "the network really has no data".
- **A pause logs a line** 「暂停 t=… readyState … 前方 …s」 ("paused t=… readyState … ahead …s"), so in a manually uploaded
  log it can be told apart whether it ended paused or stuck.
- **When the end of the file is reached without a moov either** it logs the top-level boxes (type, size, position), the
  file size and the first 16 bytes (magic number and box type, not content).
- None of these carry group names, film titles or file names (still checked by diag-verify, which treats `.label` in the
  log as an audio track name and blocks it; the field used in the line for a picture beyond the TV's limits is called
  `what`).

## Falling back to an old installed package turned the UI Chinese; new things in the log (2026-12-20, 1.3.1)

- **Falling back to an installed package older than 1.2.9 stored the UI as Chinese** (7YCY-SWRE, Tizen 6.0, Russian
  system, installed 1.2.6): after 12-12, two starts with 1.2.20 vanished without leaving a single log line, and 1.2.6's
  boot.js (which marks bad after one start that doesn't reach the home page; there was no "another try" yet) marked
  1.2.20 bad and fell back to 1.2.6 for two days (12-18 02:27 `update: 这次跑的是安装包 1.2.6； 上次用 1.2.20 启动没走到首页，标坏` ("this run
  uses the installed package 1.2.6; the last start with 1.2.20 didn't reach the home page, marked bad")). 1.2.6's
  i18n.js saw that `tg.lang.v1` was empty (the new versions store nothing for "follow the system language") and that
  there were watched records, so it stored zh (the startup line 「界面 zh（升级前就在用（保持中文），系统语言 ru-RU）」 ("UI zh (in use before
  the upgrade (keeping Chinese), system language ru-RU)")); when 1.2.22 came back, `tg.lang.fix1` had long been done,
  the stored zh was taken for a manual choice, and the UI was Chinese from then on (12-19 23:24 「界面 zh（手动选的，系统语言 ru-RU）」
  ("UI zh (chosen manually, system language ru-RU)")). Only code older than 1.2.9 stores zh by itself, and boot.js only
  ever falls back to the **installed package** — so:
  - choosing a language in the menu records one more thing, `tg.lang.menu` (`I18n.set`);
  - at startup, if the installed package is older than 1.2.9 (`Boot.info().packaged`, present in every version's
    boot.js), zh is stored, the system is not Chinese and that record is missing, then the old installed package stored
    it: delete `tg.lang.v1`, follow the system language, and log a line
    「界面语言：系统是 ru-RU，装的是 1.2.6，存着的 zh 不是菜单里选的（退回老安装包时它存的），改回跟系统语言」 ("UI language: the system is ru-RU, 1.2.6 is
    installed, the stored zh was not chosen in the menu (it was stored when falling back to the old installed package),
    changing back to following the system language"). TVs with a new installed package are left alone (those that chose
    Chinese manually earlier on a non-Chinese system, without this record, keep it — the developer's own TV is one).
    During those two days back on the old installed package it is Chinese all the same; that can't be changed.
  - the eight cases of `node test/i18n.mjs` 4b; at the end of `ONLY=lang node test/ui-emu.mjs`, check that choosing in
    the menu recorded it.
- **The probe in step 1 of a stopped download** (`probe` in tg.js, see the section of the same day in
  docs/playback-engine.md): 「重新取这条消息（新的文件引用）：取到了，文件在 DC4；探测：…（DC4，从 X MB 要 4KB）」 ("fetching this message again (new file
  reference): got it, the file is on DC4; probe: … (DC4, asking for 4KB from X MB)"), followed by how many bytes came,
  `FLOOD_WAIT_N` / `FLOOD_PREMIUM_WAIT_N`, 「10 秒没回」 ("no answer in 10 seconds") or an error. When asked to wait, the
  next line is 「Telegram 让等 N 秒（下载限速）：等完再接着下，不升级」 ("Telegram asks to wait N seconds (download rate limit): waiting it
  out, then continuing, no escalation") and 「等完了 Telegram 让等的 N 秒，接着下」 ("waited out the N seconds Telegram asked for,
  continuing the download").
- **What mtcute waits by itself**: 「tg: mtcute：upload.getFile 碰上 Telegram 让等 N 秒（FLOOD_WAIT / FLOOD_PREMIUM_WAIT），它自己在等」
  ("mtcute: upload.getFile was asked by Telegram to wait N seconds (…), it is waiting by itself") (`hookLog` in tg.js,
  taking the warnings forwarded from the background thread, and only the method name and the seconds).
- **A fresh file reference expires too**: 「新的文件引用也过期：DC4 上的授权和主连接（DC5）是 / 不是同一个人」 ("the new file reference has expired
  too: the authorization on DC4 and the main connection (DC5) are / are not the same person"),
  「删掉了别的 DC 的旧授权（notifyLoggedOut）…」 ("deleted the old authorizations on other DCs (notifyLoggedOut)…"),
  「拿到新的文件引用也马上 FILE_REFERENCE_EXPIRED，连着 3 次（文件在 DC4）：不再试了」 ("the new file reference also gave FILE_REFERENCE_EXPIRED at
  once, 3 times in a row (file on DC4): not trying again"); before scanning 「这个库里的会话没了：别的 DC 的授权一起删掉（notifyLoggedOut）…」
  ("the session in this database is gone: deleting the other DCs' authorizations with it (notifyLoggedOut)…").
- **The moov line** now has the video's edit list (「视频 elst 2 段（开头空编辑 1.000s），media_time 0.080s」 ("video elst 2 segments
  (empty edit of 1.000s at the start), …")), where the first frame is when it is not at 0, and what was rewritten in the
  audio entry (「声音条目改写（QuickTime v1，esds 从 wave 里拿出来）」 ("audio entry rewritten (QuickTime v1, esds taken out of wave)")
  — before, this was only visible in the SourceBuffer error line); the MKV header line writes a sentence when the Opus
  input sample rate is not 48000.
- **The line 「90 秒没出画面，放弃」** ("no picture after 90 seconds, giving up") includes 「解码器吐出 视频 N 帧（丢 M）、音频 K 字节」 ("the
  decoder put out N video frames (M dropped), K bytes of audio"); **the line 「接着放」** ("resuming") writes how many
  milliseconds really passed (before, it was hard-coded as 「2 秒后」 ("2 seconds later")), and when it didn't move it later
  adds 「接着放之后 N ms 才走起来」 ("only started moving N ms after resuming") or 「30 秒还没走」 ("still not moving after 30 seconds").
- **stale after first picture**: 「放着的时候解码出错（t=…），N 秒前计时器冻过、M 秒前从后台切回来：当成电视把解码管线收走了，在这里原样重开一次」 ("decode error during
  playback (t=…), the timer froze N seconds ago, came back from the background M seconds ago: assuming the TV took the
  decoding pipeline away, reopening here once unchanged"), the app's line 「…在 7:57 原样重开一次」 ("…reopening once unchanged
  at 7:57"); frozen, reopened unchanged, and frozen again: 「原样重开之后又是页面冻过的出错（…）：不改成不带声音 / 别的清晰度，照常报错」 ("after reopening
  unchanged, again an error after a page freeze (…): not changing to no sound / another quality, reporting the error as
  usual").
- None of these carry group names, film titles or file names (diag-verify still passes).

## Telling a crash from an exit; saving at once after a freeze (2026-12-20, 1.3.2, issue #9)

- **Cause**: the Tizen 6.0 TV of issue #9 (HXXC-8BCE) said "after a while the app crashes", but in the log all that
  could be seen was the last line and then the next start — a normal exit, standby and a crash all look like this (in
  that upload four sessions ended this way: paused on the evening of 12-18, playing a song on 12-19, playing at 1x on
  12-19, after four freezes on 12-20). And the ring was only saved every 15 seconds (`PERSIST_EVERY`), so in a crash the
  lines of the last ten-odd seconds were lost.
- **Where this run stopped** (`tg.diag.life`, `{s, at}`): `up` at startup; `bg` when it goes to the background / standby
  (`visibilitychange` hidden), `up` when it is back in the foreground; `out` on `pagehide`, on exiting with Back
  (`exitApp` first calls `Diag.bye()`; an exit doesn't necessarily reach pagehide) and on a reload. The time is added
  each time the ring is saved. If the next start still sees `up`, it logs a line after 「新的一次启动」 ("a new start"):
  「diag: 上次在前台的时候没了（最后记到 12-20 11:32:24，没切到后台、没走退出）：崩了、被系统关掉，或者是遥控器上的键直接关的」 ("vanished in the foreground last time (last
  recorded at 12-20 11:32:24, not in the background, no exit): crashed, closed by the system, or closed directly by a
  key on the remote"). Whether the remote's Exit key (the system closes the app directly) goes through
  `visibilitychange` / `pagehide` is not verified, so that sentence includes it; being closed by the system in the
  background (`bg`) is not logged. On the reference TV (12-20), when the system closed a self-test build in the
  foreground to install a new version, the next start did not log this line — so it seems that when the system closes an
  app by its normal procedure one of these two events is reached (which one was not told apart). Nothing is stored while
  diagnostic logs are off. Code older than this version doesn't write this record, so the first start with this version
  doesn't log it.
- **Saving at once after a freeze**: when two ticks of the player's `clockTick` are 5 seconds or more apart (the page
  was frozen) it calls `Diag.flush()`; after logging the line for going back from a changed speed to 1x (`freezeAtRate`)
  it also saves once.
- `node tools/diag-verify.mjs`: a run that ended in the foreground logs a line with the time, and another crash logs it
  again; going to the background, exiting with Back and pagehide don't log it, vanishing after coming back from the
  background to the foreground does; `flush` saves at once; with diagnostic logs off nothing is stored.

## The picture stopped and the app vanished before it moved again: the next start uploads automatically (2026-12-20, 1.3.3, issue #10)

- **Cause**: on the TU7000 of issue #10 the picture stopped, only Exit on the remote still worked, and the app was
  closed with Exit — nothing was sent (an incident upload needs js to report it, and while it was stopped nobody
  reported anything), the issue didn't give the TV's code either, and this TV could not be found in the logs.
- **The mark**: `tg.diag.life` has one more thing, `stuck: {at, t}`, stored separately from `s` (up / bg / out) — after
  it stopped, whether or not the viewer pressing Exit or turning off the TV goes through pagehide, it is still there.
  The player (`markStuck`) sets it once "data present, playhead not moving" has lasted 3 seconds (and logs a line and
  calls `flush`), and clears it when it moves again, on pause, and when leaving playback normally (`close`); leaving in
  order to reopen with a new MediaSource because it was stuck doesn't clear it, it is cleared when the new one moves.
  `Diag.stuck(on, t)` does nothing when nothing changed (the player calls it on every tick). Nothing is stored while
  diagnostic logs are off.
- **The next start**: if it sees `stuck`, it logs after 「新的一次启动」 ("a new start")
  「diag: 上次放片子时画面停住了（12-20 19:32:05，停在 t=1210.4），没走起来应用就没了（一直在前台 / 之后切到了后台 / 待机 / 之后退出了）」 ("the picture stopped while
  playing last time (12-20 19:32:05, stopped at t=1210.4), and the app vanished before it moved again (in the foreground
  all along / went to the background / standby afterwards / exited afterwards)"), and uploads it as an incident (8
  seconds later; the limits of one per three minutes and twelve per day apply), with the few lines before the stop in
  that ring. When this is there, 「上次在前台的时候没了」 ("vanished in the foreground last time") is not logged separately.
- `node tools/diag-verify.mjs`: all three endings (in the foreground all along, went to the background, pagehide) log
  that line and send one upload, which contains the stop line, and opening again doesn't send again; if it moved again
  it is cleared and not written repeatedly, and a later crash only gives the 「上次在前台」 ("in the foreground last time")
  line, which is not sent; with logs off nothing is stored.
