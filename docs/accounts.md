# Multiple accounts (accounts.js)

> This is a topic document that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now;
> below them are the background and measurements, kept as they were at the
> time, with the dates of those days.

## Conclusions

- One mtcute session database per account (`tg-session`, `tg-session-2`…), only one open at a time, switching = reload.
- Per-person local records use `Accounts.scope(key)`; the first account keeps the key names from before the upgrade.
  People are recognised by the user ID Telegram answers with.
- Signing out an account: logOut first, the database is only deleted at the next start (at that moment the background
  thread still has it open).
- Going to the background on the QR page: the background thread expires the connection, `TG.login` reconnects and shows
  a code again.

### Multiple accounts (2026-10-18, following the bilibili client)

Done as in the bilibili client: how far each video was watched is separate per person, and switching needs no password.
- **Why it is simpler than bilibili**: there the browser has only one global cookie slot, and after a second person
  scanned, requests still wore the first person's clothes (see "One TV, several people" in that CLAUDE.md). Here each
  account's session is one of mtcute's IndexedDB databases (the database name is the storage name: the first account
  keeps the original `tg-session`, later ones are `tg-session-2`, `-3`…, numbers are not reused), each with its own
  authorization key, and there is no shared slot. Only one is open at a time: switching = record the current account,
  `location.reload()`, and start the background thread with its database.
- **One per person** (`Accounts.scope(key)`): how far each video was watched, the last source, the source list, searched
  words, the audio track and subtitle choice for each video, the account number found by a web sign-in. **The first
  account (a1) keeps the key names from before the upgrade**, later ones carry `@a2`; upgrading moves no data. Shared by
  the whole TV: covers, moov / MKV header cache, video durations, UI language, the record of posters not found on the
  wiki.
- **People are recognised by user ID** (bilibili's lesson: don't only look at whether a person can be recognised): getMe
  at every start, compared with the userId recorded for this row, log
  `账号：N 个，当前 a2（库 tg-session-2，… id=…），Telegram 答的是 id=… —— 对上了` ("accounts: N, current a2 (database tg-session-2, …
  id=…), Telegram answered id=… — matched"). If a row that already has a userId doesn't match, its name is not changed.
- **Scanning an account that is already there when adding**: the new session is revoked (logOut), this row is removed,
  it switches back to the original row, and shows 「这个账号已经在这台电视上了」 ("This account is already on this TV").
- **Back on the QR page**: while adding an account → cancel and switch back to the original one; when an account's
  session is gone and needs scanning again → first switch to another account; only when this is the only account on the
  TV does it exit the app.
- **Signing out an account** (the last item on the account page, pressed twice): logOut first (the entry under "Devices"
  on the phone disappears too), then delete this person's local records; their database is **only deleted at the next
  start** — at the moment of signing out the background thread still has it open, and `deleteDatabase` would be blocked.
  The names of the databases waiting to be deleted are kept in drop in `tg.accounts.v1`.
- UI: the second-to-last item in the source list is 「账号：名字」 ("Account: name") → the account page (each account, + add an
  account, sign out of the current one). The message after switching (「已切换到 …」 ("Switched to …")) carries across the
  reload with `Store.once`.
- Desktop test (`ONLY=acct`): the fake Telegram layer answers "who am I" by the current account's database (tg-session-3
  deliberately answers as the first person), and walks through adding → switching back → adding one that is already
  there → pressing Back while scanning → signing out: progress is separate per person (1 / 0 / 1), the progress keys of
  the person who signed out are deleted, the database is deleted at the next start. One pitfall: pressing OK reloads the
  page, so the release has no page to go to in the test, and the key-press tool has to tolerate that.
- **Going to the background on the QR page (2026-10-23, someone else's Tizen 9, 1.1.2)**: 100 seconds after connecting
  to Telegram, 「启动出错 signal is aborted without reason」 ("Something went wrong while starting: …"), with the stack at
  port's `_close` ← `_onMessage`. When the main thread stands still (in the background, standby) there is no heartbeat,
  **the background thread also counts requests as heartbeats**, and if there is none for 60 seconds it expires this
  connection; on return port receives `connection_expired`, does `_close`, and the waiting `signInQr` breaks with it:
  "Worker connection expired" while waiting for a request, and between two code changes `stopSignal`'s "signal is
  aborted without reason". `again()` only takes care of ordinary requests, nobody took care of scanning, so `boot()`
  stopped here and the QR code no longer changed. Reproduced with `--loginexpiry` (all messages from port to the
  background thread are held back — stopping only the heartbeat isn't enough, since the QR page's request for a new code
  every 30 seconds keeps it alive all the same, and the first version stopped for 90 seconds without expiring): the old
  code expired at 67 seconds, `启动出错 Worker connection expired`, the code stuck at number 1; after `TG.login` recognised
  both, reconnecting and showing a code again (at most three times), all 3 steps passed and code number 2 was shown.
  While at it: pressing Back on the QR page and switching accounts are both reloads, and on unload mtcute destroys port,
  which is also an abort by `stopSignal` — before, each of these logged 「启动出错」 and reported an incident; now with
  `TG.leaving()` it neither reconnects nor logs.
- On the TV (10-18 14:37): after the upgrade the original session is a1, getMe matched, no new scan was needed, and
  startup to the home page took 2.4 seconds. Adding a second account, switching, signing out: the user said at 14:38
  that they had tried it without problems, but the log has no lines like 「添加账号」 ("adding an account"), 「切换账号」
  ("switching account") or 「账号：2 个」 ("accounts: 2") — **treat it as not yet verified on the TV**.

## A session ended elsewhere, a different person scanned, groups that can't be entered (diagnostic logs of 2026-10-28, changed 10-29)

- A Tizen 9 TV: first `刷新群…出错 401 AUTH_KEY_UNREGISTERED` ("error refreshing groups …") (this session was ended on the
  phone, or the account side revoked it), and the app carried on with every request giving 401. After reopening, `getMe`
  failed (the reason used to be swallowed, not one line), back to scanning, and **another account** was scanned — this
  row still had the original person's ID and name, `describe` judged 「对不上」 ("doesn't match") and didn't accept the name,
  then took the original person's last source and opened it on this person's account: `PEER_ID_INVALID`, the raw error
  plus the issue QR code on the screen, sent up as an incident. It was reopened three times, the same each time.
- Now: a failed `TG.me()` logs one line with the reason; **a code just scanned whose ID doesn't match** means this row
  has changed person — `Accounts.reassign` changes this row to the person who scanned, deletes the original person's
  local records (last source, how far each video was watched, source-list counts…), and reloads (Store still holds the
  old ones in memory). When a 401 like `AUTH_KEY_UNREGISTERED` / `SESSION_REVOKED` is met after reaching the home page
  (`TG.signedOut`, not including two-step verification's `SESSION_PASSWORD_NEEDED`), it reloads back to the QR page, and
  with only one account the QR page also says 「X 的登录失效了，重新扫码就好」 ("X was signed out — scan again to sign back in").
- Another TV, Tizen 5.5: a channel that had been left (`CHANNEL_PRIVATE`), opening it at startup failed, then it was
  clicked three more times in the source list, failing each time — it stayed in the source list because `videoCount`'s
  error was swallowed and the stored old count n>0 was still there. Now `TG.noAccess` (`CHANNEL_PRIVATE` /
  `CHANNEL_INVALID` / `PEER_ID_INVALID` / `USER_BANNED_IN_CHANNEL` / `CHAT_FORBIDDEN`): says 「进不去这个群或频道了：可能已经退出，或者它不再公开」
  ("Can't open this group or channel any more: you may have left it, or it is no longer public"), shows no QR code,
  isn't treated as an incident, records the count as 0 (removing it from the source list), and if it was the last
  source, it is no longer opened at launch; when it can't be opened at startup, a message says so and the first one with
  videos is opened instead.
- **12-09**: a Tizen 10 TV in Bangladesh (WPAN-TH2P) had installed a 1.2.9 that someone else had modified, and the last
  source it stored was `-1003540660263#407` (looking like "group id#topic"; we never build such an ID), so after
  upgrading to our version it tried to open it at every launch, mtcute looked for it as a username,
  `Peer with username … was not found`, and each time it was sent as an incident. `noAccess` now recognises this
  sentence too (only the kind that looks up by username: "not found" for a numeric ID means the local cache doesn't have
  it, not that it can't be entered), so as above it is explained, removed, and the first one with videos is opened.
- A QR sign-in that got a 401 halfway (another Tizen 9, `AUTH_KEY_UNREGISTERED` on `account.getPassword` more than five
  minutes after scanning, then the startup-failure page): the reason is not known yet; now it shows a new code (at most
  three times), and the lines about scanning (the time of the first code, confirmation on the phone, password asked for,
  password entered) are kept to tell it apart next time.
- `ONLY=gone node test/ui-emu.mjs` walks through both kinds on the desktop (fake Telegram layer: a channel that was
  left, a stranger scanning). Not walked through on the TV yet — neither the 401 nor the change of person can be
  produced.

## Expired connections, rate limits (diagnostic logs of 2026-11-14)

- **A connection expiring in the second of waking**: on 11-11 a Tizen 9 TV woke after six hours in standby, and the
  five-minute source refresh and opening a source both hit `Worker connection expired`, 「读不到来源里的视频」 ("can't read the
  videos in the source") was sent as an incident, and a second later the same source opened fine by itself. The three
  error lines in the log are **before** the 「重连」 ("reconnecting") line, as if they never reached `again()`'s reconnect
  (mtcute does throw `Error("Worker connection expired")`, and `gone()` recognises it; why it wasn't reached was not
  found). Now both layers catch it: `again()` reconnects at most twice for an expired connection; if `openSource` or the
  source list still meets it, `TG.recover()` reconnects and it is tried once more, not treated as an incident.
- **Expiring every 70 seconds on the QR page**: on 11-09, on a Tizen 5.0 TV (the old-TV mtcute), the connection on the
  QR page expired every 70 seconds, and before this the fourth time was sent up as 「启动出错」 ("Something went wrong while
  starting"). Expired connections are now counted separately, and as long as the QR page is open it keeps reconnecting
  and changing the code (capped at 30 times, about half an hour); when Telegram refuses the scan (401) it is still three
  times.
- **FLOOD_WAIT**: on 11-13 a TV's source-list round asked 39 chats (three searches each, two in parallel, over a hundred
  requests in less than 5 seconds), and every source opened after that gave `FLOOD_WAIT_15–21`, treated as incidents.
  mtcute itself only waits when it is within 10 seconds; `again()` waits out what it says when it is within half a
  minute, then retries (twice), and if more waiting is needed it says 「Telegram 让等一会儿」 ("Telegram asks you to wait"),
  not treated as an incident. The source-list round now asks one by one with 300 milliseconds in between (this round
  comes again every 5 minutes).
- **Too many wrong two-step verification passwords** (on 11-22 one TV got it wrong six times in a row): Telegram
  answered `FLOOD_WAIT_3536` on `auth.checkPassword` (a wait of almost an hour); before, the screen showed 「启动出错」 with
  this raw text, and it was also sent as an incident. Now `login()`, when it meets a FLOOD_WAIT after the password was
  submitted, marks it (`e.pwWait`), and the startup-failure page says 「两步验证密码错了太多次 / Telegram 暂时不让再试，59 分钟后再来」 ("Too
  many wrong two-step verification passwords / Telegram won't allow another try for now, come back in 59 minutes"),
  without an issue QR code and not treated as an incident. A FLOOD_WAIT from elsewhere at startup also says plainly how
  long to wait, but is uploaded as before (it may be that we ask for too much).

## A person stored in the session database clashes with a new one (diagnostic logs of 2026-11-26, issues #5 / #6)

- **A Tizen 10 TV (Brazil, 1.2.9 / 1.2.10)**: at startup getMe answered `401 USER_DEACTIVATED` (this Telegram account
  was deleted / banned), back to the QR page; after scanning and confirming on the phone,
  「启动出错：IDB transaction was aborted」, and after that every start's getMe gave this sentence (not a 401, so the
  authorization had already gone into the database), and scanning again gave it again. The issue only said "Conexão".
- **Cause**: `by_phone` and `by_username` in the `peers` table of mtcute's session database are **unique indexes**. The
  database still held the original person (another id), and the new person had the same phone number or username (most
  likely signing up again with the same number after deletion; a username that changed owner does the same), so the
  `put` that stores the new person reports `ConstraintError` and the whole transaction is rolled back. mtcute's
  `txToPromise` reads `tx.error` in `tx.onerror` — at that moment it is still `null` (it is only filled in once the
  transaction has really rolled back), so all that is left is "IDB transaction was aborted". `test/peer-clash.mjs`
  measured this in Chrome with mtcute's own `IdbStorage`: a different id with the same number / the same username both
  give this sentence; the same id overwriting, or no number, doesn't clash. No other table has a unique index; when the
  quota is full it is `onabort`, not `onerror` (mtcute hangs forever there, not this sentence).
- **The fix** (`peerClash` / `clearPeers` in tg.js): on meeting this sentence, open this account's database from the
  main thread and clear `peers` and `messageRefs` (only caches; the chat list fills them again), leave `authKeys` and
  `kv` alone, and try once more (each call clears only once). All requests in `again()` (getMe, sources, messages) work
  this way; when storing oneself clashes after a successful QR sign-in, no new code is shown, and after clearing it asks
  directly once who it is. One log line 「会话库里存着的人和新来的撞了…清掉 tg-session 的 peers 缓存 Nms，再来一次」 ("a person stored in the
  session database clashes with a new one … cleared the peers cache of tg-session, N ms, trying once more"). This line
  has not been seen on a TV yet — that TV will tell once it has the new version and scans again.

## After a different person scans, the other DCs' authorizations still belong to the previous person (diagnostic logs of 2026-12-20, 1.3.1)

12-15 CK3G-NR4R: getMe 401 (the previous person's session was gone) → the QR sign-in was a different person, this row
was changed to them, reload → after that, videos whose file is on DC4 (main connection DC5) gave FILE_REFERENCE_EXPIRED
at once even with a new file reference, 8–20 retries each; the same channel also had ones that could be downloaded.
mtcute's session database stores keys per DC: other DCs are set up by exporting the authorization from the main DC
(`auth.exportAuthorization` / `importAuthorization`), and it is only exported again when that DC answers
AUTH_KEY_UNREGISTERED; only `logOut` / `notifyLoggedOut` delete the other DCs' keys (`highlevel/base.js`). After a
main-DC 401 we went straight to scanning and never called it — if a different person scans and that DC4 key is still
alive, it still belongs to the previous person. Whether that is the case, the logs can't tell (Telegram may also simply
not let this account download those files), so both are done:
- when getMe says the session is gone and it is about to scan, `client.notifyLoggedOut()` first (`me()` in tg.js; port
  forwards it to the background thread; a new database has no other keys, so deleting does no harm), one log line
  「这个库里的会话没了：别的 DC 的授权一起删掉…」 ("the session in this database is gone: deleting the other DCs' authorizations with it…");
- while downloading, if the new reference expires too, on the 2nd time it asks who it is on the file's DC
  (`users.getUsers(inputUserSelf)` once over the main connection and once with `{dcId}`), and if it isn't the same
  person, `notifyLoggedOut` + `getMe` puts it right on the spot; on the 3rd time it says 「Telegram 不让下载这个文件」 ("Telegram
  won't let this file be downloaded") and doesn't try again (see the section of the same day in
  docs/playback-engine.md).
The last few items of `node test/stream-cancel.mjs`; `node test/peer-clash.mjs` passes as before (the fake client has no
notifyLoggedOut, it logs one line saying it didn't work, with no effect).

## An authorization on another DC was revoked and taken for a lost session: reloading every 5 seconds (diagnostic logs of 2026-12-20, 1.3.3)

- **Log**: 12-20 HA8P-7FY6 (Tizen 10, India): the session was revoked (getMe `SESSION_REVOKED`), signed in by QR with
  1.2.21, reached the home page; the channel covers are fetched from another DC, where the stored key was still the
  revoked one, which answered `SESSION_REVOKED`, and `again` took it for a lost session (`onSignedOut`) and reloaded.
  After the reload getMe was perfectly fine (the main DC's key is new), and the covers hit it again — once every 5
  seconds, six times in a row the first time 1.3.2 ran, so boot.js thought 1.3.2 couldn't start, marked it bad and fell
  back to the installed package 1.2.6 (「更新包启动失败：上次用 1.3.2 启动没走到首页」 ("update bundle failed to start: the last start with
  1.3.2 didn't reach the home page")). 1.3.1's `me()` only deletes the other DCs' keys when getMe itself says the
  session is gone, and here getMe was fine; 1.2.21 didn't delete them when scanning either.
- **The change** (`onlyOtherDc` in tg.js): when `again` / the download's `guard` meets a session-gone 401 (`signedOut`),
  it first asks the main connection getMe (10 seconds):
  - it answers: this is about another DC — `notifyLoggedOut()` deletes the authorizations other than the main DC's
    (along with the stored "self", which getMe right after stores back), and the next time they are needed they are
    exported again as the current person, log 「「…SESSION_REVOKED」可主连接答得上：是别的 DC 上的旧授权被收回了，删掉…」 ("“…SESSION_REVOKED” but
    the main connection answers: an old authorization on another DC was revoked, deleting…"); in `again` this request is
    tried once more, a download throws so that the player retries. When several requests meet it at the same time it
    only asks once (`dcCheck`), and deletes only once per minute; if it still fails after deleting, this one request
    counts as failed, with no reload.
  - it doesn't answer (or not within 10 seconds): the session is really gone, `onSignedOut` as before (what a download
    met used to be ignored, now it calls it too).
- `node test/other-dc.mjs` (a fake client running the real tg.js): three covers meeting it at once → deleted once, all
  fetched, no reload; still failing after deleting → fails, no reload, not deleted again; the main connection also 401 →
  `onSignedOut`; the player's download: deleted, the retry gets it, and only when the main connection fails too
  `onSignedOut`.
