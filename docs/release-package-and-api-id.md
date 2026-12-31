# The release package and the API ID / Hash (apikey.js, release.sh)

> This is a topic file that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now; what
> follows is the background and the measurement records, kept as they were written at the time, with the dates of that
day.

## Conclusions

- The release package carries this project's own API ID / Hash (Telegram's rules allow it), written in scrambled form (not
  encryption, it stops grep); one entered on the TV takes priority.
- **The ID / Hash never goes into the repository, logs, issues or release notes.**
- Telegram rejects it only on the first request of QR sign-in (`API_ID_INVALID`), and boot recognises it only when
  `login()` fails.

### The release package and the API ID (2026-10-21, issue #1: "why don't you publish a .wgt")

It used to be installable only from source, because the package has to contain an API ID / Hash. Looking up Telegram's
rules (core.telegram.org/api/obtaining_api_id, /api/terms): **a published app uses the one its publisher applied for**,
and users do not each have to apply; one phone number can have only one API ID; on a violation the responsible account
is notified first, and it is shut off only if nothing is fixed within 10 days. The Hash cannot be hidden — the source of
Telegram's official Android client has its own written in it (`APP_ID = 4`), and closed-source clients have to put it in
the package too. The approach settled on (10-21): **build in this project's own, as Nicegram does, with the entry page
as the fallback**, and no plain text in the package.
- **How the package carries it**: the package deploy.sh builds for our own TV has it in plain text (`TG_API_ID` /
  `TG_API_HASH`); the release package built by release.sh contains only `TG_API_PACKED` (8 random bytes of salt +
  byte-by-byte XOR, base64), unpacked by `unpack()` in `apikey.js`. **It is not encryption**; what it stops is grep
  after unzipping and scans for 32-digit hexadecimal strings. release.sh reads it back: no file in the package contains
  the plain-text hash, config.js does not contain the digits of the ID, and unpacking it with apikey.js itself gives
  exactly the pair in `~/.telegram-tizen.conf`.
  **The ID / Hash never goes into the repository, the logs, issues or release notes** (`test/apikey.mjs` checks that the
  hash is not in the log).
- **Order**: entered on the TV → plain text in the package → scrambled in the package. An entered one exists only after
  the one in the package was rejected, so the entered one takes priority.
- **At which step it is rejected** (measured on the desktop with the real mtcute, the real Telegram and a made-up pair of
  credentials; the same on the main thread and the background thread): `connect()` succeeds, `getMe` returns
  `AUTH_KEY_UNREGISTERED` (not signed in yet, normal), and **only the first request of QR sign-in returns
  `400 API_ID_INVALID`**. So boot recognises it only when `login()` fails (`ApiKey.rejected`): one entered on the TV →
  back to the entry page with what was just entered; the one in the package → an empty entry page saying
  「不再接受这个安装包带的 API ID」 ("no longer accepts the API ID this package ships with"). What an API ID that has been
  **shut off** returns was not measured (there is no such pair at hand), so it is treated as the same error; whether a
  session that is already signed in could still be used in that case is not known either.
- **The entry page** (`#api`, made like the web sign-in page): two fields, App api_id / App api_hash, and on the right a
  QR code to my.telegram.org/apps; inside a field the arrow keys belong to the on-screen keyboard, and 「完成」
  ("Done", 65376) / OK goes to the next field or submits; Back first closes the keyboard, and pressing it twice more quits. A
  wrong format is explained on the spot (not a number, how many characters, characters other than a–f), and the hash is
  stripped of whitespace and lowercased.
- Tested: `test/apikey.mjs` all passed (once in Chinese, once in English); the real Telegram (a one-off script in the
  scratchpad, not in the repository): the made-up pair was rejected at QR sign-in and went back to the entry page, while
  the project's pair and the scrambled pair both produced a sign-in QR code; `ui-emu.mjs` all passed. On the TV (10-21):
  installed with `--noapi`, the log said 「包里没带 API ID / Hash，也没填过，等用户在电视上填」 ("the package carries no API ID / Hash and
  none was entered, waiting for the user to enter it on the TV"); with the normal build installed again,
  「API ID 是安装包里带的」 ("the API ID is the one in the package"), the account matched, and the home screen came up in 2.6
  seconds. **Actually entering it once on the TV with the remote and the on-screen keyboard has not been done yet** (the
  search box and the web sign-in use the same input method, and both have been used on the TV).
- 1.0.0 has no automatic updates, 1.1.0 onwards has (see the next section); upgrading from 1.0.0 means installing the
  `.wgt` once more. A package signed with the same Samsung certificate installs over it, and the session and local
  records are kept.
