# MKV, multiple audio tracks, subtitles, next episode, search

> This is a topic file that [CLAUDE.md](../CLAUDE.md) points to. The "Conclusions" at the top are what holds now; what
> follows is the background and the measurement records, kept as they were written at the time, with the dates of that
day.

## Conclusions

- MKVs are almost always sent as files, so they are under "Files" in Telegram: `TG.videos` merges the "Video", "Files" and
  "Music" streams by time. Something sent as a file has no duration; it is recorded once it has been played.
- MKV has only presentation times; decode times are computed with a reordering window (starting at 4 frames, growing only
  when deeper reordering is met).
- Changing the audio track = reopening at the current position (without `changeType`). Subtitles have three sources:
  tx3g in MP4, subtitle blocks in MKV, and .srt / .ass files of the same name in the group (GBK / Big5 recognised
  automatically). When the dialogue is not in the UI language, subtitles in the UI language are turned on automatically.
- ↓ opens the menu during playback (since 1.6.0, 12-31); holding OK (650ms) still does too, and the remote's auto-repeat while it is held does not
  count as a new press.
- Exercised on the TV (10-26 `deploy.sh --samples`): MKV + AC-3 (it got into the buffer), external / embedded subtitles,
  switching subtitles in the hold-OK menu, seeking. **Not verified yet**: reopening for an audio track change staying at
  the same position, holding OK on a real remote, the next-episode countdown.

### MKV, multiple audio tracks, subtitles, next episode, search (2026-10-18)

This batch did five things: MKV, changing audio track, subtitles, automatic next episode, search. **Everything below was
tested on the desktop only and has not been verified on the TV yet.**

**Videos sent as files**: MKVs are almost always sent as files, so they are under "Files" in Telegram and
`inputMessagesFilterVideo` does not pick them out — in the first version MKVs could not be seen in the grid at all. Now
`TG.videos` merges the two streams "Video" and "Files" by time (the file stream picks mkv/webm/mp4/m4v/mov by extension /
mime, noting down .srt/.ass along the way); the paging cursor (`page.next`) is an object that app passes back unchanged.
For a chat without a single "Video", it also checks whether any of the latest 40 files is a video sent as a file.
A video sent as a file has no duration (Telegram does not know it); it is recorded once it has been played (`tg.dur.v1`);
the title is taken from the file name (`The.Last.Emperor.1987.1080p…` → "The Last Emperor 1987").

**MKV (mkv.js)**: recognised by the EBML magic number in the first 4 bytes. `readHead` reads the header and the Cues —
usually 2 requests (the first 512KB + the Cues at the end of the file), and the result is stored in the same cache as the
moov. After that, blocks are unpacked in order from the Cluster a Cue points to, reading in a single stream (in MKV the
audio and video of the same moment sit next to each other, so no split into streams is needed).
- MKV has only presentation times. Decode time = "the smallest presentation time not used yet", decided after holding
  back a few frames (the reordering window). **The window starts at 4 frames and grows only when deeper reordering is
  met**: the first version used a fixed 16 frames, and the first segment after a seek had to wait for 16 extra frames (a
  4K frame is several hundred KB), so a seek took 1.4 seconds on the desktop; even with x264 / x265 using a pyramid of
  16 B-frames the actual reordering depth only reaches 4, and the computed decode times match the sorted presentation
  times frame by frame.
- Assembling segments also works like MP4, "assemble as much as the window has yielded", without waiting to fill a whole
  second (otherwise the first segment after a seek downloads an extra second's worth of bytes). When playing from the
  start, the chunk downloaded while recognising the MKV is kept and unpacked further, saving one request.
- Desktop (limited to 2MB/s, 400ms per request): 1.6 seconds from the start (an MP4 with the moov at the front takes 0.8
  seconds; the difference is the extra read of the Cues), 1.9–2.4 seconds to resume, 0.75 seconds to seek (same as MP4).
- The dac3 / dec3 for AC-3 / E-AC-3 has to be parsed from the sync frame header of the first frame, which in most cases is
  already found within readHead's 512KB. DTS, TrueHD, Vorbis and PCM cannot be played (this generation of Samsung TVs does
  not decode DTS): if there is another audio track it switches to one automatically, and if this is the only one it plays
  without sound and says so. **MP3 audio tracks are not accepted by the MSE of desktop Chrome; not known on the TV.**
- 16 test films (one batch each made with ffmpeg and mkvmerge: three kinds of lacing, header stripping, Clusters of
  unknown size, no Cues, BlockGroup, zlib subtitles); `test/check-mkv.mjs` compares them with ffprobe frame by frame,
  and the assembled fMP4 is given to ffmpeg to decode.

**Changing the audio track = reopening at the current position**, not switching on the existing MediaSource: a different
codec needs `SourceBuffer.changeType`, the MSE on Samsung TVs is their own implementation and this has not been verified,
so reopening is the safest.
When reopening with `exact`, the playhead is put at the original second after the buffer is cleared (the frames between
the keyframe and that point are decoded but not shown); on the desktop it carries on from the same place after the
change. The audio track chosen for each film is stored in `tg.prefs.v1`.
The default audio track is taken from enabled in tkhd for MP4 and from FlagDefault for MKV; track names in MP4 are read
from the hdlr name (`handler_name` in ffmpeg), and default values such as "SoundHandler" do not count.

**Subtitles**: three sources — tx3g in MP4 (taken from the window while reading audio and video, without holding the
window back; when the whole track is packed into one small stretch at the start, that is read once separately), subtitle
blocks in MKV, and .srt/.ass files posted in the same group as the film (scored by a shared file name prefix, the title,
and the time and message ID of the post; ≥ 3 counts as "this is it").
Which one is on by default: the one chosen last time for this film → forced subtitles → **when the dialogue is not
Chinese**, Chinese subtitles (those in the file first, then files whose name matches) → off. With Chinese dialogue they
are not turned on automatically (Chinese productions mostly have burned-in subtitles).
A PGS display set is a few KB to tens of KB, and Blu-ray remuxes often carry four or five PGS tracks: once one is
settled on, only the one being shown is stored; when switching to another PGS track midway, the player re-reads from the
current position (`player.refetch`).
Subtitle timing can be adjusted (external subtitles are often a few seconds off because they were made for a different
release), and is remembered per film. At first one press was 0.5 seconds; since 12-29 one press is 0.1 seconds, faster
while held (0.1 → 0.5 → 1 second, `offStep`).

**Subtitle style** (issue #12, 2026-12-29, 1.5.0): 「字幕样式…」 ("Subtitle style…") below the subtitle list in the menu
opens a page with size (75–175%), position (2–30% from the bottom edge), colour (white / yellow / grey) and background
(none / translucent black / solid black), changed with left/right, shared by all films, one per account
(`Store.subStyle()`). The values are written as CSS variables on `#player` (`applySubStyle`).
While adjusting, the menu takes up the right side, so the subtitles move to the left and the progress bar is put away, and
if there is no dialogue at that moment a sample line is shown (`renderer.sample`). The background is one whole
inline-block: with inline elements, one box per line, translucent ones would overlap into darker strips. PGS is an
image, so that row is greyed out. Fonts were not done (the TV has few built in, and packaging a Chinese font is too
large), nor brightness (grey is used instead).
Tested on the desktop (`ONLY=substyle`), not yet seen on the TV.

**Holding OK opens the menu** (650ms, the same as holding OK on a card in the bilibili app; a short press is decided on
release): audio track, subtitles, subtitle timing, next episode.
Caught by the desktop test: **while the key is held, the remote's auto-repeat "presses OK" in the menu that has just
popped up**, and the menu closed in a flash (the bilibili app has a special guard for this too) — no OK counts while the
key is held. When OK on a card enters the player, the auto-repeat and release of that press also land in the player, so
OK is recognised only after it has been released once.

**Next episode**: episode numbers are recognised in titles and file names (S01E02, 「第3集/第三话」 ("episode 3"), EP02, [02],
" - 02"), and the series name = what is left after removing the episode number and quality words. When one ends, the
next episode with the smallest number in the same series is looked for in the loaded list, and if there is none at most
3 more pages are loaded to look; an 8-second countdown at the bottom right, OK plays now, Back does not play it.

**Search**: item 0 of the source list. `searchGlobal` searches the two streams "Video" and "Files" (so MKVs whose file
name matches come up too), and the results are put in the grid as a source (the card shows the group name). The last 12
search terms are kept (typing with the remote is slow). Search results are not remembered as the "last source"; at
launch the app still opens the last group.

The toast during playback was moved to the top of the screen: at the bottom it covers the subtitles (seen in a
screenshot).

(On 10-26 `deploy.sh --samples` exercised on the TV: MKV + AC-3 (it got into the buffer; whether there was sound was not
listened to), external and embedded subtitles showing, switching subtitles in the hold-OK menu, seeking in MKV; see the
last section.)
**To verify on the TV**: whether MKV plays (especially AC-3, HEVC), reopening for an audio track change staying at the
same position, subtitles showing, holding OK (the auto-repeat interval of a real remote), the next-episode countdown;
and the earlier one — coming back after more than a minute in another app, the background thread reconnecting. It was
installed on 10-18 at 13:32, and at 13:46 the report was that everything had been tried and was fine; but the log for
that period has only one MP4 playback (3.7GB, first picture in 6.6 seconds), and although MKV, changing audio track,
choosing subtitles, search and next episode all write to the log, there is not one such line — **treat them as not
verified yet**, and cross them off once their log lines are seen on the TV.
