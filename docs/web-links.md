# Web links (web.js / sites.js)

> This is a topic document that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now;
> below them are the background and measurements, kept as they were at the
> time, with the dates of those days.

## Conclusions

- The probe before an MP4 is played (one byte, to learn the size and the redirect) is asked again once when nothing answers
  within 8 seconds, then given 15 more (1.6.0, 2026-12-31). archive.org normally answers in 0.4–1 s; in the TV self-test it
  once did not answer for 15 s, and the app fell back to `video.src`, which cannot play it on the TV ("video error 4").
  Reopening right after leaving was suspected and ruled out: ten times in a row on the TV, with and without the cache, all fine.
- Of the messages with links in a group, those that have a site rule, or that are directly `.m3u8` / `.mp4`, are mixed
  into the grid with the videos by time. **Site rules don't go into the repo** (`sites.local.js`); only the archive.org
  one is included (`sites.js`, asks the public API and picks the clearest MP4; its collection pages and search result
  pages act as lists, the only web lists an ordinary user can add).
- Resolving: first fetch the page with XHR, and if nothing is found use a hidden frame (a widget can read cross-origin
  frames). Cloudflare sometimes blocks XHR and sometimes doesn't, so retry after a while; the address written literally
  in the message takes priority over the normalised one in Telegram's preview.
- **MP4 is not given to `video.src`** (Samsung's own player with MP4 from the web: one gave error 2 after two seconds,
  one gave error 4 directly): `Web.httpSource` finds out the size and the address after redirects and hands it to the
  playback engine, which reads it in segments; only when the server doesn't accept Range does it fall back to
  `video.src`. HLS goes to hls.js.
- List links act as sources; a list that needs sign-in is signed in to only once, and the account number is used to read
  the public address instead (cross-site cookies can't be stored).
- When the address alone doesn't tell a video page from a list (archive.org's `/details/<ID>`): the rule's `kind` asks
  once and web.js remembers it on the TV (`tg.webKind.v1`), and tg.js calls `Web.learn` before reading the links in a
  group, waiting at most 3 seconds.
- What we say: **not every link can be played** — direct links, archive.org, sites with a rule written on this machine;
  DRM, YouTube and most video sites don't work.

### Web links: post a site's video link in a group and the TV resolves and plays it (2026-10-02)

The idea: post a website's video link in a Telegram group, and the TV resolves the video and plays it, like a browser.
`app/js/web.js`; HLS is played with hls.js 1.7.3 (`app/js/vendor/`, MSE). Of the messages with links in a group
(`inputMessagesFilterUrl`, the most recent 40), those that have a site rule, or that are directly `.m3u8` / `.mp4`, are
mixed into the grid with the videos by time; the card says 「网页 · 站名」 ("web page · site name").

**Site rules don't go into the repo**: `web.js` is only the framework. Rules are written with `Web.register({...})` in
`app/js/sites.local.js` (in `.gitignore`), which boot.js loads after `web.js` and `sites.js`; without this file that
line does nothing; `deploy.sh` still includes it when packaging. The exception is archive.org (`app/js/sites.js`, in the
repo, see the last section). The format of a rule (how to find the address on a video page, how to parse a list page,
whether sign-in is needed, how to sign in) is described at the start of `web.js`.

**The method: first fetch the page with XHR and look for the address; if it isn't found, open the page in a hidden
iframe and read the variables in the page** (a widget can read cross-origin frames, measured in the douyin project; the
frame has ads and may autoplay a video, so it is torn down once the address is found). Every open resolves again
(addresses often carry a signature and expire within hours); when playback hits a fatal network error, it resolves again
and continues from the same place.

- **Cloudflare sometimes blocks XHR and sometimes doesn't**: on the desktop the same page gave 403 once and 200 once,
  and on the TV often the first two are blocked and the third gets through; for curl / Node's fetch it is always 403,
  and real Chromium opening the page gives 200. Once a frame has opened and passed the check, XHR gets through
  afterwards (the same cookie). So when blocked it retries after 0.3 / 0.6 / 1.2 seconds, and if the first page is still
  blocked it opens a frame once. **When it is blocked a frame doesn't necessarily help either**: on the TV the frame
  landed on the browser's own error page (`chromewebdata`), while on the desktop the same frame was fine.
- **The address written literally in the message takes priority**: the address in Telegram's preview has the trailing
  "/" normalised away, and on some sites the one without "/" is a 404 — that is what tripped it the first time on the
  TV.
- However desktop Chrome is launched (`--disable-web-security`, site isolation off, a separate user directory), a
  `file://` page can't read cross-origin frames; the TV can. When `test/web.mjs` takes the frame path, it disguises the
  test page as an address on that site itself, so the frame is same-origin with it.
- Cover: the preview image Telegram generates for the link → the page's og:image (and og:title along with it).
- Measured on the TV (an HLS site, 720p, AES-128, not DRM): resolving 226ms (XHR), playlist 629ms, first segment of
  1.3MB 190ms, **first picture 2.9 seconds**; download 8.1 MB/s (~25 times the bitrate), buffer ahead steady at 30
  seconds (maxBufferLength); seeking to an unbuffered place 0.53–0.91 seconds.
- What can't be done: official platforms with DRM; YouTube, whose signature changes often, is not done on the TV.

#### List links as sources (2026-10-02)

Post the link of a list page in a group (an address the rule's `list` recognises), and the source list gets one more
item at the top, with its videos on the right, fetched page by page as you scroll down (the rule's `parseList`). Sources
are stored by the group they were posted in (`tg.webSources.v1`), and at launch, when the source list opens, and every 5
minutes with the source list, those groups are refreshed together — the first version only read a group when that group
was opened, so after the user posted a link it never showed up on the TV.

- **The sign-in state is probably not usable**: a site's session cookie often has no SameSite set (= Lax). The TV page
  is `file://`, cross-site to the site — measured on the desktop, after XHR from a `file://` page **not one** of that
  site's cookies was stored. So a list that needs sign-in (`needLogin`) is signed in to only once, and the account
  number returned by the sign-in API is used to read the public address instead (`publicUrl`); only the number and the
  name are stored (`tg.webAccount.v1`), not the password.

- When launching into the last source and that source needs sign-in, the sign-in box doesn't pop up by itself (otherwise
  it would pop up every time one enters from the TV's home screen); the grid says 「按确认登录」 ("Press OK to sign in").
- The sign-in box is two input fields we draw ourselves: focusing one brings up the on-screen keyboard, and the
  keyboard's 「完成」 ("Done") (65376) jumps to the next field / submits; Back inside a field first closes the keyboard.
- `tizen debug` (Web Inspector) won't open on this TV (the bilibili project measured that long ago); what happens on the
  TV can only be seen in the logs.
- **The bilibili client's application ID is `BiLiSpiKe0.BiliSpike`** (the probe version grew straight into the
  production one, the name was not changed). On 2026-10-01 another session cleaning up "spike" took it for the probe
  version and uninstalled it; the user found out on 10-02, and after it was installed back the ID was changed to
  **`BiliTvApp0.Bilibili`** at the user's request (bilibili repo c604fcf). **Before uninstalling any app from the TV,
  list them first, compare with each project's config.xml, and ask the user.**
- **Deployment hung**: an old sdb server had been running for 17 hours on the Mac, `sdb devices` showed device but
  `sdb shell echo` didn't answer, and `tizen install` waited 13 minutes without a word. deploy.sh now tries `shell echo`
  before installing, and if it doesn't get through does `sdb kill-server` and reconnects; an installation over 4 minutes
  counts as failed.

### The archive.org rule and the README screenshots (2026-10-26)

Films for promotion: public film groups are almost all pirated, so they are left alone; two kinds that can legally be
forwarded are used: Blender's open movies (CC BY) and old films in the public domain / CC0 on archive.org. Can one say
"any link posted in a group can be watched, replacing casting" — **not any link**: direct links, archive.org, sites with
a rule written on this machine; DRM, YouTube and most video sites don't work. The README's wording is "**this is not
casting**: the TV fetches the original film itself, in original quality, and once it is posted from the phone you can
put the phone down", not "replacing casting".

**sites.js** (the only site rule in the repo, in boot.js's SCRIPTS, shipped with updates, not in PACKAGED): the video
page `/details/<ID>` (also `/details/<ID>/<file name>` and `/embed/<ID>`) doesn't fetch the web page, it asks
`archive.org/metadata/<ID>`. The og:video in the page is the converted copy, 640 wide, while the API often has the
original high-definition version (Sita Sings the Blues: the page gives 640×360, the API has 1920×1080 7.2 Mbps). How it
picks is written in the file header: .mp4, not private, within the group of the longest duration, the highest resolution
with ≤1080 lines and ≤10 Mbps. A collection (`/details/feature_films`) is plainly said not to be a video.
- **The API occasionally returns 200 + an empty `{}`**: in the first desktop test two films in a row did this, and a
  while later the same request was fine — if it is empty, it asks again a second later.
- web.js got two optional hooks with it: `resolve(u, H)` (for sites with a public API, the page isn't fetched) and
  `title(t)` (the title in Telegram's preview is "His Girl Friday : Free Download, Borrow, and Streaming : Internet
  Archive", and before it was only cut at " - " and " | "); `Web.title` is used by tg.js.
- **`siteOf` changed its order**: a rule with `path` that matches comes before "ends in .mp4 is a direct link" —
  `/details/<ID>/Night.mp4` is a web page, and used to be taken for a file. Rules without `path` still come after direct
  links (the one in this machine's sites.local.js has a path, so it isn't affected).
- While at it: the hidden frame path threw an error when a rule didn't have `fromWin` (`s.fromWin(w)` without a check),
  fixed; `test/web.mjs` had not run since diagnostic logs were added (the test page has no `Diag`, `Diag.priv` threw and
  was taken for 「放不了」 ("can't play")), so the test page got a fake one, and it also loads sites.js.

Measured on the desktop (`node test/web.mjs <video page>`, the real archive.org, ~1.6 MB/s over one connection from this
Mac to archive.org):

| | Picked | Resolving | First picture | Seek | Resume |
|---|---|---|---|---|---|
| Sita Sings the Blues | 1920×1080 7.2 Mbps (of 14 MP4s) | 366ms | 3.8 s | 7.0 s | 4.8 s |
| The General (1926) | 960×720 1.7 Mbps | 367ms | 7.2 s | 1.9 s | 3.4 s |
| His Girl Friday (1940) | 640×480 0.8 Mbps | 647ms | 8.8 s | 1.5 s | 2.7 s |

**On the TV (`deploy.sh --samples`, two rounds on the same day)**: resolving passed for all three (190–910ms, XHR to the
API works in the widget). **Giving the direct MP4 link to `video.src` (Samsung's own player) doesn't work**: Sita 1080p
had its first picture in 4 seconds and two seconds later `video error 2`; The General directly `video error 4` — on
desktop Chrome they are all fine. Before this, the only web links measured on the TV were HLS (hls.js + MSE); the `.mp4`
path had never been walked on the TV. Changed to **the same playback engine as Telegram's videos**: web.js's
`httpSource` (first asks for one byte, learns the size from Content-Range and remembers the storage node address after
the 302; after that one request reads from the wanted position to the end, cut into chunks of Player.CH, each waiting
for throttle first), and app.js's `playWeb` takes it through `openMse`; only when the server doesn't accept Range does
it fall back to `video.src`. The moov cache is keyed by "page address | file size". Second round after the change:

| TV | First picture | 30 s of continuous playback | Seek forward 15 s (to a place not downloaded yet) |
|---|---|---|---|
| Sita 1080p (4.1GB, moov of 2.7MB at the start) | 4.9 s (probe 1.0 s + moov 1.6 s) | no stutter, 36 s buffered ahead | first picture in 0.94 s |
| The General 720p (957MB) | 3.1 s | — | — |
| Sintel official MKV (1.1GB, resuming from 1:40) | 1.4–2.7 s | — | first picture in 0.65 s |

- **MKV, AC-3 and subtitles have been walked through on the TV**: MKV header + Cues in two requests, 0.7 seconds; AC-3
  5.1 went into the SourceBuffer (when the buffer is full the log says audio[98.9–130.2]) and wasn't taken for
  unplayable; the GBK Chinese subtitle file in the group switched on by itself and the screen showed 「这把刀有段黑暗的过去」 ("This
  blade has a dark past."); the hold-OK menu had 10 embedded + 1 file; switching to the embedded English in the menu
  immediately gave "It has shed much innocent blood.". The keys were dispatched keydown / keyup events, not a real
  remote.
- **Whether AC-3 has sound, nobody has listened yet**: `webkitAudioDecodedByteCount` on this TV is always 0 for AAC too
  (Samsung's MSE doesn't count, desktop Chrome does), so it can't be measured.
- In the self-test Sintel's data source is also `httpSource` (without a size hint): the TV can read Content-Range on a
  cross-origin response (1180090590, 143ms).
- In the first round getMe didn't answer for 60 seconds after connecting to Telegram (the UI stayed on the startup
  page); in the second round startup to the home page took 24.6 seconds, and 3.6 seconds with the normal build back —
  connecting to Telegram was slow at that time, and it isn't on the same path as this change.
- An MP4 cut out of the middle with `-c copy` (the edit list covers 3.3 seconds of video preroll, audio starts at -1
  second) **has no picture for 90 seconds on the desktop** in the playback engine (the screenshot clips were cut exactly
  this way, `video.src` can play them). If someone really cuts one like this and posts it in a group it will do the
  same; not changed; the screenshot clips were re-encoded instead.

### archive.org collection and search pages as lists (2026-11-29)

Cause: a list needs `list` / `parseList` in a site rule; the archive.org rule in the repo only recognised single videos,
and the rules that recognise lists are all in this machine's `sites.local.js`, which neither the release package nor the
update bundle carries — for an ordinary user, whatever list link they posted in a group, nothing happened. Lists were
added to the archive.org rule and shipped with an update.

- **Collections and videos are both `/details/<ID>`**, and `playable` / `listable` are synchronous (tg.js sorts them one
  by one), so the address alone can't tell them apart. The rule gets an optional hook `kind(u, H)`: if it has to ask it
  returns a Promise (archive.org asks `/metadata/<ID>/metadata`, a few KB, and looks whether `mediatype` is
  `collection`), if it needn't (`/details/<ID>/<file name>`, `/embed/`) it returns null. web.js records the answer on
  the TV by the normalised address (`tg.webKind.v1`, shared by the whole TV, keeps 500); once it is known to be a list,
  `siteOf` no longer takes it for a video page, `listOf` recognises it, and the name in the source list is the title the
  API gives ("Feature Films"). `Web.learn(urls, 3000)` is in tg.js's `links()`, before sorting videos / lists: it only
  asks about ones not seen before, waits at most 3 seconds, treats ones it didn't wait for as video pages this time (a
  card), and records them once answered, so the next time that group is opened it is right. If there is no such item
  (the API returns `error`) it is recorded as a video page, and resolve explains it when played; if the API returns an
  empty `{}` nothing is recorded and it asks again next time.
- **The contents of a list come from `advancedsearch.php`**, not from the web page (the page is assembled by script):
  web.js gets an optional hook `loadList(u, page, H)`, which like `parseList` returns `{items, next, total}`.
  Conditions: `mediatype:movies`, `format` includes one of the h.264 / MPEG4 kinds, not a lending item
  (`-access-restricted-item:true`). Without format, the first of Feature Films by downloads is one that only has a
  torrent file left; with it, 29657 → 29405 videos, and taking the first 24 of three collections to see whether there is
  a playable MP4: Feature Films 24/24, Silent Films 24/24, Classic TV 23/24.
- **Sorting**: collections by total downloads (`downloads desc`). What comes first by this week (`week desc`) are
  freshly uploaded pirated films, while by total downloads old films come first. Search pages with the page's `sort=`
  (`-downloads`, `title`…) are sorted by it; a field the API doesn't recognise gives `UNSUPPORTED_SORT`, so only a few
  are recognised, the others go by total downloads.
- The search page `/search?query=…` (also with `and[]=` / `not[]=` filters) is known to be a list from the address
  alone, so it uses `list` and needn't ask; in the source list it is called 「archive.org · <搜索词>」 ("archive.org ·
  <search term>").
- Cover `archive.org/services/img/<ID>` (180×124, enlarged on the card, visibly blurred, recognisable); the duration is
  the `runtime` written by the uploader ("1:17:26", "108 min", "50m", "22 hours 32 minutes", "Approx 9 Minutes"…);
  ambiguous ones like "1:25 min" are not shown.
- `test/weblist.mjs` used to load only `sites.local.js` and not `sites.js`, so running archive.org only said it wasn't
  recognised; added, and each link goes through `Web.learn` first.

On the desktop (`node test/weblist.mjs`, the real archive.org): asking whether it is a collection 178–514ms; a page of
48 videos 576–2139ms; Feature Films 29405 in total, Silent Films 3518, searching "chaplin" 1800.
`ONLY=ia node test/ui-emu.mjs` (the fake links() calls `Web.learn` first like tg.js): the message 「左边多了 2 个来源」 ("2 new
sources on the left"), source list 「搜索 | 播放记录 | 网页 Feature Films | …」 ("Search | History | Web Feature Films | …"), list
215ms 48/29405, the first video (Sex Madness, 640×480 310MB) first picture in 2.4 seconds. On the TV
(`deploy.sh --samples` with three more steps): asking about two addresses 391ms, Feature Films recognised as a list, the
video page still a video; two pages 48 + 48 (1130 + 239ms); the first video in the list resolved in 378ms. In the same
round Sita 1080p 「连着放 30 秒」 ("30 seconds of continuous playback") stuttered 6 times (archive.org only gave 0.70 MB/s at
that time and the film needs 0.9); the same day before the change, at 15:27, it also stuttered like this once, while
16:10 / 16:21 both passed, so it has nothing to do with the list.

### A link the site no longer serves (2027-01-02)

- F2EC-2APK opened a direct MP4 link it had played before (it resumed at 2:07): the probe got HTTP 403, `video.src` was tried as usual and failed too, and the screen said "video error 4" with the issue code. When the probe was
  answered with 401 / 403 / 404 / 410 and the TV's player then fails as well, it now says that the website no longer serves the link, and it is not an incident. `video.src` is still tried first: some sites only
  refuse requests with a `Range` or from a page. `ONLY=refused node test/ui-emu.mjs`.
