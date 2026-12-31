# Old TVs: Tizen 6.0, Tizen 5.5

> This is a topic document that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now;
> below them are the background and measurements, kept as they were at the
> time, with the dates of those days.

## Conclusions

- **Minimum Tizen 5.0 (Chromium 63, from 1.2.2)**. There are two mtcute bundles: the normal `tg.bundle.js` (chrome69,
  needs BigInt) and the old-TV `tg.legacy.js` (chrome63, big numbers replaced with JSBI); boot.js chooses by
  `typeof BigInt`. **It has not run on a real 5.0 TV yet** (see "Tizen 5.0" below).
- Syntax: the esbuild target in `build/bundle.sh` follows `required_version`; `tools/syntax-verify.mjs` checks every
  script against that generation's engine (`node --check` can't see it).
- APIs: filled in by `build/src/compat.js` (AbortSignal's reason / throwIfAborted / any, globalThis, Object.fromEntries,
  queueMicrotask, TextEncoder.encodeInto, Symbol.description), checked by `test/compat.mjs`.
- mtcute's wasm: lowered to MVP with binaryen (only Chromium 75 on accepts non-trapping float-to-int conversion); if it
  isn't lowered completely, no package is built.
- Testing old engines on the desktop: Chromium snapshots (69 = 576753) + bare CDP (Playwright can't drive them);
  open-source Chromium has no H.264 / AAC.
- **It has not run on Tizen 5.5 or 6.x TVs yet**; waiting for diagnostic logs.
- **Tizen 4.0 and earlier (Chromium 56) is not supported, and it says so** (from 2026-11-14): boot.js looks at
  `typeof WebAssembly`, and without it loads no scripts at all and only writes a block 「这台电视太老了」 ("this TV is too old")
  (Chinese or English by the system language, Back exits); diag.js isn't loaded either, so nothing is sent. On 11-01…03
  five Tizen 4.0 TVs in Egypt and Vietnam had 1.2.6 installed: a row of js errors (WebAssembly not defined, `...` and
  `await` not parsed), and on the screen 「mtcute 没加载起来，要重装」 ("mtcute didn't load, reinstall") — reinstalling doesn't
  help either. One of them (VFFY-ZART) later got connected step by step and played a video, still with version number
  1.2.6; it looks like someone porting it themselves, not the official package. This path is checked by `update-verify`.

### Won't open on Tizen 6.0 (2026-10-23, diagnostic logs of other people's TVs)

Two Tizen 6.0 TVs (Chromium 76) had 1.1.2 installed, and every start gave "Uncaught SyntaxError: Unexpected token (
@tg.bundle.js:1", followed by "TGLib is not defined" (one of them was reopened about ten times in one minute).
`config.xml` had `required_version="6.0"` from the skeleton on, but esbuild always had `--target=chrome120`.
- Syntax in the 1.1.2 package newer than Chromium 76: private methods `#m()` in 11 places (accepted from 84; the first
  is `#realloc()` in @fuman/utils' `BufferPool`, and the error was exactly about the `(` after it), `??` in 458 places,
  `?.` in 389 places (from 80). `node --check` can't see it, since node on the development machine accepts everything.
- **Syntax**: one bundling place, `build/bundle.sh` (shared by deploy / release), target chrome76, the package is 1.5%
  larger (2.81 → 2.85MB). `tools/syntax-verify.mjs` parses with acorn every script in the package and the background
  thread's text, checks them against a table of "from which Chromium on it is accepted", and refuses anything newer than
  the generation of required_version — it reports the three kinds above for the 1.1.2 package and passes the new one.
- **APIs** (esbuild can't lower these; filled in by `build/src/compat.js`; each was grepped in the built package):
  `AbortSignal.prototype.throwIfAborted` (from 100) — @fuman/net calls it before connecting the WebSocket, and without
  it **Telegram isn't reached, no error, it waits forever**; `signal.reason` (from 98) — without it what is thrown on
  cancellation is undefined; `AbortSignal.any` (from 116) — merges signals when retrying. Tizen 6.5–7.0 (Chromium 85–94)
  can parse the 1.1.2 package, and by this inference gets stuck at connecting to Telegram (there are no logs from TVs of
  those generations).
- **Measured on desktop Chromium 76.0.3809** (snapshot 665002, Rosetta): the 1.1.2 package gave exactly the error seen
  on the TV (`1:2406`); the new package is parsed, `TGLib` exists, the QR code appears, the background thread connected
  to Telegram in 1.5 seconds and answered `AUTH_KEY_UNREGISTERED` (not signed in yet, so it did connect); in the same
  package without the throwIfAborted patch, `getMe` didn't answer for 20 seconds. The background thread has to be
  started from localhost: on the desktop a blob worker started from `file://` has no `crypto.subtle` (on the TV both the
  page and the thread are a secure context, so there is no such problem). **It has not run on a Tizen 6.0 TV yet** — the
  diagnostic logs after those two TVs install the new version will tell.
- **The shell number was not changed**: `tg.bundle.js` isn't shipped with updates, so by the rules `SHELL` should go 1 →
  2; it didn't, and the fingerprint of shell 1 in `update/shell.json` was changed to the new package's. If it had gone
  up, Tizen 9 TVs in normal use would never get updates again and would have to reinstall; without it, for a TV that
  receives the 1.1.3 update bundle nothing changes from now (`app/js` doesn't depend on anything in the new package),
  while the syntax and patches Tizen 6.x–8.0 needs are in the new package and can only be had by reinstalling the wgt,
  whether it goes up or not. The bundling parameters used not to be in `vendorPrint()` (changing only `--target` wasn't
  caught); now `bundle.sh` and `compat.js` are both counted.
- **Auto-update can't replace mtcute, so the screen says plainly that it must be reinstalled** (1.1.5): TVs of those
  generations do auto-update to the new code, but `tg.bundle.js` is still 1.1.2's and `TGLib` doesn't exist — before,
  they ended at 「连不上 Telegram，检查网络后按确认重试」 ("Can't connect to Telegram, check the network, then press OK to retry"),
  which looks like a network problem. Now `boot()` checks at the very start, `要重新安装一次` ("Reinstall the app once")
  (install the latest version again with Apps2Samsung), log `mtcute 没加载起来（TGLib 不存在；装的 …，跑的 …）` ("mtcute didn't load
  (TGLib doesn't exist; installed …, running …)"), and it reports an incident once (so one can count how many are still
  stuck on the old package). Both startup-failure screens go through `bootFail()`, and the blank QR code area on the
  right is hidden. Checked on the desktop in Chinese and English with `tg.bundle.js` blocked; normal startup on the TV
  is not affected.
- **A package that parses but was built before 1.1.3 also has to be reinstalled** (10-24): a Tizen 8.0 TV (Chromium 108)
  with 1.1.2 installed and 1.1.5 running: `TGLib` exists, it connects, signs in and lists videos, but every download
  gave `AbortSignal.any is not a function` (only in Chromium 116, not filled in by the old package), no picture for 90
  seconds, and it only said it couldn't play; after giving up it was still retrying every 10 seconds. The new package's
  `compat.js` also fills it in on the main thread, so when `boot()` sees on the main thread that `AbortSignal.any` /
  `throwIfAborted` is missing, the package is old: the same 「要重新安装一次」, log
  `安装包里的 mtcute 用不了（这台电视没有 AbortSignal.any，包里也没补；…）` ("the mtcute in the installed package can't be used (this TV has no
  AbortSignal.any and the package doesn't fill it in; …)"), with the incident text unchanged (so they can still be
  counted). Chromium 116 and up is not affected. When it gives up at 90 seconds it stops this video's download.

### Tizen 5.5 (2026-10-26, issue #2 "Support for tizen OS v5?")

In the diagnostic logs, a Tizen 5.5 TV (UA `Tizen 5.5 … 69.0.3497.106`) installed 1.1.7 on 10-25 (`required_version` is
6.0, it installed anyway), and someone was modifying the package on it step by step and pushing forward: first
"Unexpected token =" (class fields, Chromium 72) → after lowering the syntax "Object.fromEntries is not a function" (73)
→ after filling that in, stuck at mtcute's wasm: "Compiling wasm function #58:deflate_compute_true_cost failed: Invalid
opcode (enable with --experimental-wasm-sat_f2i_conversions)" (non-trapping float-to-int, Chromium 75).
- **Tizen 5.0 (Chromium 63) can't be done**: the mtcute package has 246 BigInt literals (`0n`, `1n`…), BigInt only
  exists from 67, and as syntax it can neither be lowered nor filled in.
- **How 5.5 is done**: `required_version` in `config.xml` → 5.5; target in `build/bundle.sh` → chrome69; `compat.js`
  fills in globalThis (71), Object.fromEntries (73), queueMicrotask (71), TextEncoder.encodeInto (74, used by mtcute to
  write TL strings), Symbol.description (70); **the wasm is lowered to MVP with binaryen (a devDependency of build,
  pinned to 123.0.0)**: `--llvm-nontrapping-fptoint-lowering --signext-lowering --llvm-memory-copy-fill-lowering`, and
  if it fails `--mvp-features` validation afterwards, no package is built. Only the one without SIMD is lowered (the one
  with SIMD is only used on engines from 91). The lowered one matches the original item by item on sha256 / sha1 / IGE /
  CTR / compress / decompress (57KB → 51KB). `--all-features` makes the memory.copy lowering report "Memory64 and
  multi-memory not supported", so they have to be listed one by one.
- **Measured on desktop Chromium 69** (snapshot 576753 = 69.0.3497.0, Rosetta): Playwright can't drive one this old, so
  bare CDP (`/json/new` creates the page, Runtime / Page domains); in headless mode the renderer process crashes on
  launch (under Rosetta it needs `--no-sandbox`). The real mtcute with the real Telegram: the background thread
  connected in 221ms and a login code appeared; the UI (fake data) renders the same as in the new version; a VP9 MKV
  plays and seeks. H.264 / AAC can't be tested — open-source Chromium doesn't include these two decoders.
- The shell number was not changed: `tg.bundle.js` changed (target, patches, wasm), and under the exception "only
  changing the build target or adding missing APIs" the fingerprint of shell 1 in `update/shell.json` was changed to the
  new one. A 5.5 TV has to install the new wgt anyway. **It has not run on a Tizen 5.5 TV yet**; waiting for that TV's
  diagnostic log.

## Tizen 5.0 (2026-10-26, the person in issue #2 has 5.0)

At first it was thought impossible (mtcute has 246 BigInt literals), but looking again: **native BigInt is only in 14
files**; mtcute's 64-bit integers (message IDs, access_hash) use the `long` library (Long.js), and Map keys are its own
LongMap — so there is no pitfall of "a JSBI object as a key, compared by identity". BigInt is only used in the handshake
(DH, RSA, factoring pq, primality tests), two-step verification (SRP) and a few utility modules; downloads and video
playback don't go through it.

- **Converting the whole package with babel-plugin-transform-bigint doesn't work**: where it can't be sure of the type,
  `i++` / `typeof` simply throw; and even if let through, in mtcute's Pollard-rho BigInt and numbers are compared mixed
  (`r >= i`, `i++` on a BigInt), and `KNOWN_DH_PRIME === dhPrime` turned into JSBI becomes an identity comparison (never
  equal, so every handshake runs 40 rounds of a 2048-bit primality test). So: the big-number utilities, bigint-utils,
  the primality test and factoring pq are **replaced whole by hand-written JSBI versions**
  (`build/legacy/jsbi-bigint.js`); the handshake and two-step verification are **patched line by line** (`patches.mjs`,
  where each original line must appear exactly once, so the build stops as soon as mtcute changes); the few not used
  (reading and writing 64-bit numbers, bit reading, MTProxy, the speed meter) are given to the plugin for syntax
  conversion (the two places that throw changed to leave things as they are).
- Modular exponentiation uses bn.js's Montgomery multiplication (2048-bit: bn.js 63ms, JSBI 160ms, native 8ms, Node).
  `test/legacy-bigint.mjs` compares against native BigInt at random, 2681 items all the same (gate for deploy /
  release).
- Chromium 63 also lacks: `AbortController` (66; 63 doesn't even have `new EventTarget()`, so listeners are recorded by
  ourselves), `trimStart` / `trimEnd` (66), `DataView`'s `get/setBig(U)Int64` (67, handed to JSBI's functions of the
  same name) — `build/legacy/prelude63.js`, joined after JSBI at the very front of the package. When `compat.js` wraps
  `abort()` it doesn't pass the reason, and the prelude's `abort` must not overwrite it again (caught by
  `test/compat.mjs`).
- In our own code there is only one place, `\p{P}\p{S}` in `cover.js` (from 64): built at run time, and if it can't be
  built it falls back to a written-out list of punctuation ranges.
- `syntax-verify` works by file: mtcute's normal bundle (and its background thread's text) is checked at 69, the others
  (including tg.legacy.js and hls.js) at 63.
- **Measured on desktop Chromium 63** (snapshot 508566 = 63.0.3239.0): with the real Telegram the login code took 4
  seconds (8 seconds with JSBI's modular exponentiation; under 1 second on 69). Two 2048-bit modular exponentiations are
  the bulk of it, and they are computed only once per data centre (the key is stored). Open-source Chromium 63 has no
  H.264 and doesn't take VP9 in MP4 either, so playback can't be tested. Driving it: Chromium 63's `KeyboardEvent`
  constructor doesn't take keyCode, so use `createEvent` and attach it afterwards; the background thread's log only
  shows with `Target.setAutoAttach`, and mtcute's log is forwarded to the main thread for printing.
- **On the TV** (`deploy.sh --legacy`: forces loading the old-TV one on Tizen 9 with `tg.mtcute.v1 = legacy`):
  connecting to Telegram, recognising the person, fetching videos, downloading and playing a 1.3GB HEVC video all passed
  (first picture in 3.2 seconds; the normal one took 5.4 seconds for the same video). **It has not run on a real Tizen
  5.0 device yet**; a 2019 TV is slow, and the first sign-in and the first download of a file from another data centre
  may each take 5–15 seconds.


## The first log of a real Tizen 5.0 device (2026-10-28, uploaded manually)

The JSBI mtcute connected on a real Tizen 5.0, QR sign-in succeeded and the account matched — 1.2.2's path works in the
wild. But the first start didn't log a single line in 36 seconds (the user reopened it), the second took 2.5 minutes
from startup to successful sign-in, and after signing in there wasn't a single 「来源」 ("source") line (a normal TV has one
within 3–5 seconds). It may be that the JSBI handshake takes a minute or two on this TV, or it may be stuck; it can't be
told apart. Now the QR lines include 「第一张码，从进程启动 N ms」 ("first code, N ms since the process started"), and the source
line includes 「会话列表 N ms」 ("chat list N ms").
