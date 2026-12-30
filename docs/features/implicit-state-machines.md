---
title: Implicit state machines
owner: TBD
---

# Implicit state machines

Static reading of the source at `c42b01a`. Nothing here was verified at runtime.

## State machine catalog

Entries are grouped by inventory area and keep their original IDs. "Status:" carries the inventory classification; where an entry is latent that is stated on the same line. "Code:" and "Docs:" lines carry the repository-relative spans as cited in the inventory (with corrections noted in "Evidence and limitations").

### Playback

#### PB-01 Global binding

Status: undocumented.
Initial state: Detached.
Transitions:

- Mount -> element bound; setup [Tauri] shares the registration promise.
- Failure -> registered and late callbacks unwound; logs and allows retry.
- Destroy -> stops, invalidates lifecycle, unlistens even pending results and detaches.
- Reactive tray send -> best effort, not an acknowledgement state.
  Effects: Element binding is installed on mount; tray sends remain best effort.
  Reset and error: Failure unwinds registered and late callbacks, logs and allows retry; destroy invalidates lifecycle and detaches.
  Code: `src/lib/components/global-player.svelte:7-30`; `src/lib/stores/playback-store.svelte.ts:1893-1921`; `src/lib/stores/playback-store.svelte.ts:2173-2218`.
  Docs: `docs/features/playback/states.md:77-84` (view diagram omits binding).

#### PB-02 Play intent and abort

Status: partial.
Initial state: Empty (disabled).
Transitions:

- Text entered -> play armed; Play [cached, unchanged, no history id] -> replay.
- Generate [save succeeds] -> clears abort/error -> busy -> remembers content on success; finally clears busy.
- Stop [synthesizing] -> resets locally first, latches abort, suppresses speak rejection; abort IPC failure logs.
- Next generation -> clears latch.
  Effects: Local busy exists in the component; the docs track synthesis, not local busy.
  Reset and error: Save and abort paths as above; finally clears busy; IPC failure only logs.
  Code: `src/lib/components/play-page.svelte:227-231`; `src/lib/components/play-page.svelte:414-475`; `src/lib/components/play-page.svelte:549-577`; `src/lib/components/playback-controls.svelte:12-44`.
  Docs: `docs/features/playback/states.md:115-121`.
  Note: PlayMode is an explicit string union, not an enum. Stop paths also appear in CT-14 and PB-13; neither is a dedup mapping.

#### PB-03 Play settings barrier

Status: undocumented.
Initial state: Unloaded.
Transitions:

- Fetch [latest, mounted, clean] -> baseline installed.
- Initial fetch failure -> mock baseline plus error.
- Tracked change -> debounce -> serialize snapshot -> write [different from last success].
- Generate -> flushes first or returns error.
- Destroy -> cancels timer and attempts dirty write.
  Effects: The write is skipped when the snapshot equals the last success; destroy attempts a dirty write.
  Reset and error: Initial failure falls back to mock plus error; serialization failure logs without poisoning the tail.
  Code: `src/lib/components/play-page.svelte:297-375`; `src/lib/components/play-page.svelte:386-410`; `src/lib/components/play-page.svelte:636-652`; `src/lib/components/play-page.svelte:553-565`.
  Docs: `docs/features/playback/data.md:57-66` (dictionary only describes values).

#### PB-04 Restore into Play

Status: undocumented.
Initial state: No selection.
Transitions:

- Mount [reading parameter and history effective] -> look up or show missing.
- Match -> resets prior content identity and error, restores text then profile, persists before optional fresh generation.
- Failure -> text retained with error.
- Reading-started [not generating] -> replaces input.
  Effects: Restore persists before any optional fresh generation; reading-started overwrites the edit buffer.
  Reset and error: Failure keeps text with error; prior identity and error are reset on match.
  Code: `src/lib/components/play-page.svelte:581-632`.
  Docs: `docs/features/history-cache/data.md:127-133` (replay events do not describe edit-buffer recovery).
  Note: Primary for the replay-restore lifecycle; HS-15 maps here.

#### PB-05 Batch load ownership

Status: partial.
Initial state: Idle.
Transitions:

- Activate -> installs mutable load target, resets progress [index zero], announces before decode.
- Resume/decode/render [generation current] -> installs source and plays unless paused.
- Load -> masks pause/end; play sets flags.
- Stale work -> exits.
- Current failure -> stops and reports.
- Stop -> bumps generation and clears load, masks pause through next timer.
  Effects: Generation guards stale work; load masks pause/end until the next timer.
  Reset and error: Stop clears load and masks pause; current failure stops and reports; docs omit masks.
  Code: `src/lib/stores/playback-store.svelte.ts:566-607`; `src/lib/stores/playback-store.svelte.ts:615-675`; `src/lib/stores/playback-store.svelte.ts:699-718`; `src/lib/stores/playback-store.svelte.ts:1123-1175`; `src/lib/stores/playback-store.svelte.ts:1623-1669`.
  Docs: `docs/features/playback/states.md:101-118`.

#### PB-06 Rendered URL cache

Status: undocumented.
Initial state: Empty.
Transitions:

- Build [matching pitch/effect] -> reuse.
- Build miss -> revokes old entry; uses raw bytes [unity/no effect], else renders decoded audio.
- Invalidated generation -> empty result.
- Render error -> follows batch catch.
- New audio or teardown -> revokes.
  Effects: Matching pitch/effect reuses a URL; miss revokes the prior object URL before rendering.
  Reset and error: Invalidated generation yields an empty result; render errors follow the batch catch.
  Code: `src/lib/stores/playback-store.svelte.ts:861-937`; `src/lib/stores/playback-store.svelte.ts:1123-1145`; `src/lib/stores/playback-store.svelte.ts:2201-2215`; `src/lib/stores/playback-store.svelte.ts:1164-1172`.
  Docs: `docs/features/playback/flows.md:69-72` (flow mentions render only).

#### PB-07 Lookahead slot

Status: undocumented.
Initial state: Empty.
Transitions:

- Speculate [playing, next, context, not loading/streaming] -> promise.
- Take [index, generation, pitch, effect match] -> transfers URL; mismatch discards; rejection falls back to demand.
- Stop/finish -> drops even unresolved results via deferred revocation.
  Effects: Speculation fills one slot; a mismatched or rejected entry is dropped and demand synthesis resumes.
  Reset and error: Mismatch discards; rejection falls back to demand; deferred revocation on stop/finish.
  Code: `src/lib/stores/playback-store.svelte.ts:589-607`; `src/lib/stores/playback-store.svelte.ts:938-1024`; `src/lib/stores/playback-store.svelte.ts:1249-1257`; `src/lib/stores/playback-store.svelte.ts:1641-1644`.
  Docs: `docs/features/playback/states.md:106-109` (diagram skips speculation).

#### PB-08 Replay and rewind memory

Status: undocumented.
Initial state: Empty.
Transitions:

- Index zero -> replaces corpus; later unique indices -> append.
- End -> retains bounded rewind; previous -> pops; seek -> rebuilds slices [missing -> null].
- Replay [count equals first total] -> repopulates and resets terminal/wait; else -> store tries current URL.
- Clear -> retains corpus; reset -> erases.
  Effects: Rewind memory is bounded and rebuilt from slices; clear keeps the corpus.
  Reset and error: Missing slice maps to null; reset erases corpus; docs cover forward only.
  Code: `src/lib/stores/playback/fragment-queue.ts:58-73`; `src/lib/stores/playback/fragment-queue.ts:143-160`; `src/lib/stores/playback/fragment-queue.ts:198-215`; `src/lib/stores/playback/fragment-queue.ts:237-278`; `src/lib/stores/playback-store.svelte.ts:1603-1622`.
  Docs: `docs/features/playback/states.md:106-110`.

#### PB-09 Batch seek gap

Status: partial.
Initial state: No timer.
Transitions:

- Relative seek [playing element, finite nonzero delta, within fragment] -> pauses, moves, rearms gap.
- Pause callback -> masked.
- Timeout -> clears and plays [not paused]; rejection swallowed.
- Stop -> cancels.
- Boundary -> can use previous or advance.
  Effects: A gap timer serializes the seek with playback; the pause callback is masked.
  Reset and error: Timeout rejection swallowed; stop cancels the timer; docs give duration not reentry.
  Code: `src/lib/stores/playback-store.svelte.ts:676-718`; `src/lib/stores/playback-store.svelte.ts:1697-1762`; `src/lib/stores/playback-store.svelte.ts:1644-1646`.
  Docs: `docs/features/playback/flows.md:132-136`.

#### PB-10 Session seek target

Status: undocumented.
Initial state: None.
Transitions:

- Absolute seek [valid index/time, matching processing batch] -> updates current load or seeks element.
- Retained other target -> invalidates generation and activates.
- Missing target -> remembered until matching arrival retries.
- Wrong session -> ignored; session change/finish -> clears.
  Effects: A deferred target parks a seek until the matching fragment arrives.
  Reset and error: Session change or finish clears; wrong session ignored.
  Code: `src/lib/stores/playback-store.svelte.ts:580-582`; `src/lib/stores/playback-store.svelte.ts:1221-1229`; `src/lib/stores/playback-store.svelte.ts:1771-1799`; `src/lib/stores/playback-store.svelte.ts:1254-1258`.
  Docs: `docs/features/playback/flows.md:118-127` (relative flow lacks deferred target).
  Note: Primary owner of the deferred/parked seek target; BR-16 and BR-17 map here.

#### PB-11 Stream contention

Status: partial.
Initial state: Free.
Transitions:

- Free -> scheduler owner.
- Matching chunks -> feed; competitors behind batch/stream -> held unless ignored.
- Completion -> tags held run.
- Release -> takes lowest key, drops incomplete runs without final or completion, then falls back to batch.
- Caps -> evict/refuse; nonowner failure -> can drop its run.
- Stop -> clears holds.
  Effects: One scheduler owner; held runs are tagged and released lowest-key-first.
  Reset and error: Incomplete runs drop without final or completion; caps evict/refuse; docs mention holding only.
  Code: `src/lib/stores/playback-store.svelte.ts:221-280`; `src/lib/stores/playback-store.svelte.ts:299-398`; `src/lib/stores/playback-store.svelte.ts:1296-1323`; `src/lib/stores/playback-store.svelte.ts:1635-1642`.
  Docs: `docs/features/playback/states.md:119-123`.

#### PB-12 Stop fence

Status: partial.
Initial state: Open.
Transitions:

- Stop -> snapshots stream else batch id, closes.
- Anonymous or same stream -> rejected; different named stream -> reopens.
- Batch -> rejects matching non-null id only.
- Synthesis true -> clears both; rejection silent.
  Effects: Fence identity is asymmetric between stream and batch rejection.
  Reset and error: Synthesis true clears both; rejection silent; docs finding describes timing but not asymmetric guards.
  Code: `src/lib/stores/playback-store.svelte.ts:1199-1209`; `src/lib/stores/playback-store.svelte.ts:1370-1383`; `src/lib/stores/playback-store.svelte.ts:1628-1634`; `src/lib/stores/playback-store.svelte.ts:2116-2124`.
  Docs: `docs/features/playback/states.md:133-134`.

#### PB-13 Terminal attribution

Status: partial.
Initial state: No failure/session.
Transitions:

- Activation -> binds session.
- Failure [held nonaudible] -> drops and displays only; else -> latches error and marks terminal.
- Finish -> chooses completed/error; stop -> chooses cancelled.
- Report [session] -> consumes before IPC, rejection ignored; inactive matching session -> clears.
- Synthesis true -> resets failure.
  Effects: Session-bound attribution chooses terminal labels.
  Reset and error: Report consumes before IPC; rejection ignored; inactive matching session clears; synthesis true resets failure; docs omit consumption.
  Code: `src/lib/stores/playback-store.svelte.ts:1249-1276`; `src/lib/stores/playback-store.svelte.ts:1357-1362`; `src/lib/stores/playback-store.svelte.ts:1657-1666`; `src/lib/stores/playback-store.svelte.ts:2022-2025`; `src/lib/stores/playback-store.svelte.ts:2053-2068`; `src/lib/stores/playback-store.svelte.ts:2116-2124`.
  Docs: `docs/features/playback/states.md:117-121`.
  Note: Canonical for terminal attribution (HS-15 maps here); CT-14 stop surfaces reach it without a dedup mapping.

#### PB-14 Context lifetime

Status: undocumented.
Initial state: Absent.
Transitions:

- Idle warmup [same lifecycle] or demand -> creates.
- Idle timer [still idle, non-Linux] -> marks parked and suspends.
- Reading [not paused] -> cancels timer and resumes parked/suspended.
- Suspend -> fire-and-forget; awaited resume failure -> follows load catch.
- Teardown -> cancels and closes.
  Effects: Parked/suspended context is a lifecycle the loading flag does not model.
  Reset and error: Resume failure follows load catch; teardown cancels and closes; loading flag does not model parking.
  Code: `src/lib/stores/playback-store.svelte.ts:1026-1119`; `src/lib/stores/playback-store.svelte.ts:1144-1175`; `src/lib/stores/playback-store.svelte.ts:2181-2210`.
  Docs: `docs/features/playback/states.md:118-119`.

#### PB-15 Analyser wiring

Status: undocumented.
Initial state: Unwired.
Transitions:

- Setup once -> creates media source/analyser.
- Start -> sets wanted.
- Loop [wired and consumer enabled] -> gate refresh reevaluates.
- Stop -> cancels; destroy -> releases.
  Effects: Analyser wiring is established once and released on destroy.
  Reset and error: Setup throws into load catch; no separate analyser state in the diagram.
  Code: `src/lib/stores/playback/analyser.ts:37-90`; `src/lib/stores/playback/analyser.ts:112-133`; `src/lib/stores/playback-store.svelte.ts:1148-1156`; `src/lib/stores/playback-store.svelte.ts:2188-2189`; `src/lib/stores/playback-store.svelte.ts:1169-1172`.
  Docs: `docs/features/playback/states.md:75-84`.

#### PB-16 PCM playout

Status: partial.
Initial state: Empty.
Transitions:

- Accumulate frames/remainder [valid PCM16]; malformed input -> dropped.
- Threshold or short-tail marker -> starts scheduling.
- Final -> flushes and seals, cancels idle fallback.
- Last source end [finished and inactive] -> completes once.
- Pause -> toggles user latch/context; stop -> disconnects and resets.
  Effects: Remainder and drain guards decide when scheduling starts and completes.
  Reset and error: Malformed input dropped; stop disconnects and resets; docs identify prebuffer and timer but not remainder/drain guards.
  Code: `src/lib/stores/playback/pcm-stream.ts:440-524`; `src/lib/stores/playback/pcm-stream.ts:527-620`; `src/lib/stores/playback/pcm-stream.ts:731-756`.
  Docs: `docs/features/playback/states.md:123-123`; `docs/features/playback/states.md:137-137`.

#### PB-17 Stream seek debt

Status: undocumented.
Initial state: Zero.
Transitions:

- Backward [started with history] -> rebuilds from retained media.
- Forward beyond available or before start -> accrues wall debt.
- Output -> trims or drops frames until repaid; fully skipped sealed drain -> can complete.
- Invalid delta -> ignored; stop -> resets.
  Effects: Wall debt models upcoming audio that must be skipped or trimmed.
  Reset and error: Invalid deltas ignored; stop resets; seek flow lacks future debt.
  Code: `src/lib/stores/playback/pcm-stream.ts:311-418`; `src/lib/stores/playback/pcm-stream.ts:584-620`; `src/lib/stores/playback/pcm-stream.ts:680-699`.
  Docs: `docs/features/playback/flows.md:118-136`.

#### PB-18 Rate rescheduling

Status: undocumented.
Initial state: Initial scheduler rate.
Transitions:

- Change [positive finite product, changed positive inputs] -> pulls future native chunks back, adjusts offset and schedules again [started].
- Invalid or no change -> ignored.
- Format change -> replaces stretcher; fragment seam -> flushes.
  Effects: Rate change reschedules already-queued native chunks.
  Reset and error: Invalid/no change ignored; fragment seam flushes; config fields do not describe rescheduling.
  Code: `src/lib/stores/playback/pcm-stream.ts:253-286`; `src/lib/stores/playback/pcm-stream.ts:632-671`.
  Docs: `docs/features/playback/data.md:57-66`.

#### PB-19 Stretch pipeline

Status: undocumented.
Initial state: Fresh.
Transitions:

- Push [nonempty] -> bypass or feed/drain; no output yet -> null.
- Flush -> pads and caps to owed frames, resets even on bypass; nothing owed -> null.
- Batch wrapper -> scopes processing to buffer.
  Effects: DSP state is retained across pushes; flush caps its output to the owed frame count, then resets the counters.
  Reset and error: Flush resets; nothing owed yields null; flow lacks retained DSP state.
  Code: `src/lib/stores/playback/time-stretch.ts:182-277`; `src/lib/stores/playback/time-stretch.ts:319-339`.
  Docs: `docs/features/playback/flows.md:69-72`.

#### PB-20 Live radio tail

Status: undocumented.
Initial state: Constructed with pending samples.
Transitions:

- Start once -> starts wobble.
- Samples arriving [started] -> start sounds; [finished] -> click only; [disposed] -> ignored.
- Fetch/decode failure -> null sample cached per context.
- Finish -> stops static, clicks and arms disposal; stop -> disposes immediately, cancels timer and disconnects.
  Effects: Radio tail samples are state-gated per context.
  Reset and error: Failed fetch/decode caches null; finish arms disposal; stop disposes; effect settings omit tail.
  Code: `src/lib/stores/playback/effects/live.ts:46-65`; `src/lib/stores/playback/effects/live.ts:156-204`; `src/lib/stores/playback-store.svelte.ts:1341-1355`; `src/lib/stores/playback-store.svelte.ts:1649-1650`.
  Docs: `docs/features/playback/data.md:63-66`.

#### PB-21 Finish subscription

Status: partial.
Initial state: New weak registration false.
Transitions:

- Finish [unscoped or request resolves to same present reading] -> latches true.
- Poll every 25 ms -> checks flag before deadline; timeout -> false.
- Drop -> unregisters; signal -> prunes dead references.
  Effects: A finish waiter is weak-registered and polled.
  Reset and error: Timeout false; drop unregisters; docs name waiters not registration lifetime.
  Code: `src-tauri/src/playback_signal.rs:36-88`; `src-tauri/src/playback_signal.rs:198-225`.
  Docs: `docs/features/external-control/README.md:74-74`.

#### PB-22 Rust sink (latent)

Status: partial; latent (hypothetical play path).
Initial state: Idle blocking receive.
Transitions:

- Hypothesis: Play/PlayStreaming [interrupt vs queue] -> nonempty polls, pause/resume, stop/drain clears playing and falling edge clears entry.
- Play error -> logged; disconnect -> exits.
- Toggle -> also emits web event.
  Effects: `AudioCommand` and `RetriggerMode` are explicit enums; sink presence/empty/paused is implicit.
  Reset and error: Play errors logged; disconnect exits; no production play sender was found.
  Code: `src-tauri/src/audio/player.rs:17-69`; `src-tauri/src/audio/player.rs:70-184`; `src-tauri/src/audio/player.rs:243-302`; `src-tauri/src/audio/player.rs:358-365`; `src-tauri/src/audio/player.rs:396-469`; `src-tauri/src/commands/playback.rs:92-106`; `src-tauri/src/commands/playback.rs:155-163`.
  Docs: `docs/features/playback/states.md:136-136` (docs establish no production play sender, not the internal loop).
  Note: Primary for Rust sink existence/empty/paused; HS-17, HS-16 and CT-14 map here.

#### PB-23 Rust sample reader (latent)

Status: undocumented; latent.
Initial state: Fresh construct.
Transitions:

- Construct [valid header] -> buffered reader; parse failure -> returns Err.
- Next [insufficient frame] -> refills; bytes -> resets cursor; EOF or read error -> latches exhaustion (error warns); insufficient data -> None.
- New reader -> resets.
  Effects: Exhaustion is latched on the reader.
  Reset and error: Parse failure returns Err; EOF/read error latches exhaustion with a warning; idle finding does not model the decoder.
  Code: `src-tauri/src/audio/stream.rs:19-133`; `src-tauri/src/audio/stream.rs:135-174`; `src-tauri/src/audio/stream.rs:233-254`.
  Docs: `docs/features/playback/states.md:136-136`.

### Synthesis

#### SY-01 Immediate admission

Status: partial.
Initial state: Raw input.
Transitions:

- Submit [clipboard or supplied] -> retain trigger original, sanitize, reject blank.
- Submit [valid] -> wait app mutex under captured generation -> guard -> shared turn -> resolve profile.
- Abort while waiting or stale on acquisition -> exits successfully.
- Profile error -> unwinds both locks.
  Effects: Trigger original is retained before sanitization; the two waits and late config snapshot are distinct.
  Reset and error: Abort/stale exits successfully; profile errors unwind both locks.
  Code: `src-tauri/src/commands/tts/synthesis.rs:1375-1462`; `src-tauri/src/commands/tts/synthesis.rs:1287-1300`; `src-tauri/src/abort.rs:58-89`.
  Docs: `docs/features/playback/flows.md:30-89` (first-audio flow omits the two distinct waits and the late config snapshot).

#### SY-02 Queued retrigger

Status: partial.
Initial state: Unbound text.
Transitions:

- Submit [nonblank] -> snapshot effective config before turn.
- Submit [Interrupt] -> global abort before new reading scope.
- Acquire [stale] -> successful no-op.
- Otherwise -> start trigger after processing.
  Effects: Config is captured before the turn; an outer error closes the trigger path.
  Reset and error: Successful cancellation is not Err; outer error closes trigger path.
  Code: `src-tauri/src/commands/tts/synthesis.rs:2252-2348`; `src-tauri/src/commands/tts/synthesis.rs:2374-2390`.
  Docs: `docs/features/playback/flows.md:30-89` (playback overview does not contrast early snapshot with immediate path).

#### SY-03 Turn pressure

Status: undocumented.
Initial state: Free, flush false.
Transitions:

- Acquire [even uncontended] -> sets flush before lock.
- Polling holder [flush] -> submits without waiting for lead.
- Acquisition -> clears bit; drop -> releases mutex.
- Render [busy] -> refuses without requesting flush.
  Effects: Multiple waiters share one bit, not a count; first acquisition can clear pressure for others.
  Reset and error: Acquisition clears the bit; drop releases the mutex; render busy refuses without flush.
  Code: `src-tauri/src/commands/tts/queued_gate.rs:22-59`; `src-tauri/src/commands/tts/queued_gate.rs:74-90`; `src-tauri/src/commands/tts/synthesis.rs:1762-1784`; `src-tauri/src/commands/tts/synthesis/render.rs:45-50`.
  Docs: `docs/features/playback/README.md:50-80` (JIT overview lacks waiter multiplicity and reset semantics).

#### SY-04 Cancellation identity

Status: partial.
Initial state: Generation snapshot, optional request, helper or reading identity.
Transitions:

- Stop [global] -> kill tracked CLI, advance generation, clear busy, emit abort and stop.
- Stop [request cancelled OR generation mismatch] -> stale at checkpoint, suppress output.
- New scope -> samples new generation; supplied older generation -> remains stale.
  Effects: Generation and optional request are sampled into the scope; helper scopes carry no reading.
  Reset and error: Stale checkpoints suppress output; a supplied older generation remains stale.
  Code: `src-tauri/src/abort.rs:25-121`; `src-tauri/src/commands/tts/synthesis.rs:1207-1235`; `src-tauri/src/commands/tts/synthesis.rs:1646-1651`.
  Docs: `docs/features/playback/flows.md:139-183` (stop flow covers global effects but not construction-time race or helper identity).
  Note: Primary for global abort/cancellation; CT-04, CT-12, CT-13 and CT-14 map here for their stop/kill projections.

#### SY-05 Busy projection

Status: undocumented.
Initial state: False.
Transitions:

- Guard creation -> atomic true, tray refresh and boolean event.
- Drop including errors -> false, without speaker transfer.
- Immediate guard -> precedes turn; queued guard -> follows queue setup.
- Latent store [Tauri setup] -> mirror last event; outside Tauri or setup failure -> null, no resync.
  Effects: Overlapping guards can reset early; the playback view is not this non-counted producer or dormant subscriber.
  Reset and error: Emit failure warns; outside Tauri or setup failure leaves null with no resync; no setup caller found in src.
  Code: `src-tauri/src/commands/tts/helpers.rs:13-53`; `src-tauri/src/commands/tts/synthesis.rs:1425-1437`; `src-tauri/src/commands/tts/synthesis.rs:2425-2439`; `src/lib/stores/synthesis-store.svelte.ts:4-23`.
  Docs: `docs/features/playback/states.md:75-138`.
  Note: Primary for the synthesis busy bit projected to tray; IN-12 maps here.

#### SY-06 Queue contents versus cursor

Status: partial.
Initial state: Empty Idle.
Transitions:

- Queued run -> clear and populate -> loop writes current index independently of status.
- Latent skip -> changes cursor, not loop iterator.
- Stop flag observed -> clear and return; normal tail -> clears.
- Abort after synthesis -> can return before tail, leaving contents until next clear.
  Effects: Explicit `QueueStatus` is documented; the residual vector and independent iterator are not.
  Reset and error: Stop clears and returns; normal tail clears; abort after synthesis may leave contents until next clear.
  Code: `src-tauri/src/fragment_queue.rs:81-155`; `src-tauri/src/commands/queue.rs:31-85`; `src-tauri/src/commands/tts/synthesis.rs:2425-2436`; `src-tauri/src/commands/tts/synthesis.rs:2480-2558`; `src-tauri/src/commands/tts/synthesis.rs:2599-2615`; `src-tauri/src/commands/tts/synthesis.rs:2713-2730`.
  Docs: `docs/features/playback/states.md:23-49`.

#### SY-07 Lead and clock recovery

Status: partial.
Initial state: New waiter per boundary.
Transitions:

- Poll [matching moving playhead within lead, later index or projected wall deadline] -> submit; paused -> blocks ordinary advance.
- Missing progress -> wait then open after 5 s loss; mismatches -> 600 s escape.
- Lead -> uses peak cost with bounds then half-duration floor at playback rate.
- Abort -> wins before overrides.
  Effects: `JitDecision` is explicit; clock phases are inferred.
  Reset and error: Abort wins; missing progress opens after 5 s loss; mismatches have 600 s escape.
  Code: `src-tauri/src/commands/tts/jit.rs:21-79`; `src-tauri/src/commands/tts/jit.rs:124-205`; `src-tauri/src/commands/tts/synthesis.rs:1754-1807`.
  Docs: `docs/features/playback/flows.md:90-115` (seek flow does not enumerate clock fallback).

#### SY-08 Seek high-water mark

Status: partial.
Initial state: Empty slot.
Transitions:

- Seek [same session] -> retain maximum target; [different] -> replace.
- Queued boundary [matching through target] -> bypass pacing.
- Missing session -> misses; replay -> skips wait; immediate pagination -> supplies false.
- Cancellation -> exits without consuming slot.
  Effects: Within one session the target does not shrink; path asymmetry exists.
  Reset and error: Cancellation exits without consuming slot.
  Code: `src-tauri/src/commands/tts/jit.rs:214-246`; `src-tauri/src/commands/tts/synthesis.rs:1911-1931`; `src-tauri/src/commands/tts/synthesis.rs:2499-2526`.
  Docs: `docs/features/playback/flows.md:100-119` (seek description omits non-shrinking target and path asymmetry).

#### SY-09 Post-process eligibility and return

Status: partial.
Initial state: Original text.
Transitions:

- Gate [enabled, requested, length or explicit override, experimental and compatible] -> early HUD and await provider.
- Skip or failure or preserve mismatch -> original; success -> class-specific sanitization.
- Immediate -> rechecks abort before reading-started; queued -> emits directly after await, even if stop intervened.
  Effects: Explicit `SkipReason` (`Disabled`, `NotRequested`, `TooShort`, `ExperimentalOff`, `Unsupported`); queued passes false.
  Reset and error: Skip/failure/preserve-mismatch fall back to original; queued emission is not rechecked against stop.
  Code: `src-tauri/src/commands/tts/synthesis.rs:1462-1504`; `src-tauri/src/commands/tts/synthesis.rs:2355-2386`; `src-tauri/src/post_process/mod.rs:181-227`; `src-tauri/src/post_process/mod.rs:248-305`; `src-tauri/src/post_process/mod.rs:252-259` (corrected; see Evidence).
  Docs: `docs/features/text-preparation/flows.md:70-131` (fallback documented, not cancellation window or HUD ordering).

#### SY-10 Output routing

Status: partial.
Initial state: Resolved backend.
Transitions:

- Miss [pagination needed and output disabled] -> fragments.
- Otherwise [enabled stream, capable and ready, compatible effects, near-unit speed, no file mode] -> live; else -> batch.
- Abort -> no dispatch.
- File enabled but directory empty -> suppresses live selection yet falls through to playback; already emitted audio -> avoids duplicate send.
  Effects: Routing combines streaming capability, readiness, effects, speed and file mode.
  Reset and error: Abort dispatches nothing; already-streamed audio is not resent.
  Code: `src-tauri/src/commands/tts/synthesis.rs:680-696`; `src-tauri/src/commands/tts/synthesis.rs:1572-1649`; `src-tauri/src/commands/tts/synthesis.rs:1673-1719`; `src-tauri/src/commands/tts/synthesis.rs:2190-2202`.
  Docs: `docs/features/playback/flows.md:30-88` (first-audio path omits inconsistent file settings).

#### SY-11 File commit

Status: undocumented.
Initial state: Audio in memory.
Transitions:

- Save [non-WAV] -> adjust WAV suffix and convert; otherwise -> copy bytes.
- Write -> remove old sidecar -> optionally write new captions.
- Conversion or write error -> propagates.
- Metadata failure -> warns without rolling audio back.
  Effects: Partial file success is possible; the old sidecar is removed before optional new captions.
  Reset and error: Conversion/write errors propagate; metadata failure warns without rollback.
  Code: `src-tauri/src/commands/tts/synthesis.rs:2090-2134`.
  Docs: `docs/features/playback/flows.md:30-89` (playback handoff does not specify partial file success).

#### SY-12 Live stream terminal state

Status: partial.
Initial state: No PCM.
Transitions:

- Receive explicit `ChunkItem` -> accumulate PCM and caption updates, emit chunks and terminal marker on success.
- Empty or failed drain -> error; non-aborted failure -> signals `playback-stream-failed`; abort -> suppresses callback output.
- New invocation -> resets buffers.
  Effects: Empty drain errors; terminal marker only on success.
  Reset and error: Aborted output suppressed; failed drain signals playback failure unless aborted.
  Code: `src-tauri/src/tts/stream.rs:37-46`; `src-tauri/src/tts/stream.rs:184-210` (corrected; see Evidence); `src-tauri/src/commands/tts/synthesis.rs:578-661`; `src-tauri/src/commands/tts/synthesis.rs:723-822`.
  Docs: `docs/features/engines/flows.md:169-207` (transport flow does not fully specify consumer-side abort versus failed drain).

#### SY-13 Local probe

Status: undocumented.
Initial state: Untested.
Transitions:

- Test [local spec] -> blocking Hello clip -> inspect output -> health result, not playback.
- Missing spec, malformed clip or synthesis failure -> diagnostic.
- Next test -> recomputes.
  Effects: One-shot reading flow is not probe result classification.
  Reset and error: Failures yield a diagnostic; next test recomputes.
  Code: `src-tauri/src/commands/tts/health.rs:206-344`; `src-tauri/src/commands/tts/health.rs:426-466`.
  Docs: `docs/features/engines/flows.md:81-123`.
  Note: Primary for probe result classification; CF-13 maps here.

#### SY-14 Daemon verdict and batch recovery

Status: partial.
Initial state: No pending start.
Transitions:

- Prewarm [superseded sequence] -> abandon.
- Eligible key -> pending -> clear pending and pool or remember unsupported key.
- Explicit invalidation -> enables retry.
- Batch [stream collection error] -> one-shot after failed worker discards daemon; distinct from live failure after delivery.
  Effects: Superseded prewarm is abandoned; unsupported key is remembered until invalidation.
  Reset and error: Batch collection failure falls back to one-shot; daemon discarded by failed worker.
  Code: `src-tauri/src/tts/local_daemon.rs:452-509`; `src-tauri/src/tts/local_daemon.rs:553-644`; `src-tauri/src/tts/cli.rs:648-677`.
  Docs: `docs/features/engines/states.md:19-59` (slot diagram covers eviction and failed begin; distinguish supersession and collection fallback).

#### SY-15 Wrapper request loop

Status: partial.
Initial state: Loaded serve process.
Transitions:

- READY 2 -> await input -> per-request header and framed PCM -> end -> await next line.
- Qwen example: blank ignored, no header raises, exception emits negative frame, EOF exits.
- Rust -> may discard despite Python loop surviving; Tontaube -> can degrade captions independently.
  Effects: Loop framing is wrapper-local; Rust and Python lifetimes can diverge.
  Reset and error: Exception emits a negative frame; EOF exits; Rust may discard the process.
  Code: `scripts/engines/copyspeech-kale.py:170-225`; `scripts/engines/copyspeech-kitten.py:116-179`; `scripts/engines/copyspeech-kokoro.py:147-207`; `scripts/engines/copyspeech-neutts.py:268-321`; `scripts/engines/copyspeech-piper.py:158-220`; `scripts/engines/copyspeech-pocket.py:85-143`; `scripts/engines/copyspeech-qwen.py:124-150`; `scripts/engines/copyspeech-tiny-voca.py:160-217`; `scripts/engines/copyspeech-tontaube-flash.py:321-388`.
  Docs: `docs/features/engines/flows.md:24-80` (Rust-side protocol does not model wrapper-local recovery across all nine loops).

#### SY-16 Wrapper timing accumulation

Status: partial.
Initial state: New utterance.
Transitions:

- NeuTTS [long] -> split, advance emitted sample clock and UTF-16 offsets; Kokoro -> batches native candidates; Piper -> maps phone groups.
- Tontaube -> estimates, disables caption work on failure while continuing audio.
- Next utterance -> rebuilds local accumulators.
  Effects: Timing provenance is per wrapper; per-request caption degradation exists.
  Reset and error: Tontaube disables caption work on failure; next utterance rebuilds.
  Code: `scripts/engines/copyspeech-neutts.py:157-267`; `scripts/engines/copyspeech-kokoro.py:56-146`; `scripts/engines/copyspeech-piper.py:55-157`; `scripts/engines/copyspeech-tontaube-flash.py:105-193`; `scripts/engines/copyspeech-tontaube-flash.py:348-386`.
  Docs: `docs/features/engines/flows.md:24-80` (protocol does not establish timing provenance or per-request degradation).

#### SY-17 Edge process completion

Status: partial.
Initial state: Fresh process.
Transitions:

- Audio/boundary events -> collect -> write audio then mapped sidecar -> exit zero.
- Exception including sidecar failure -> report structured error and exit one; audio may already exist.
- Retry -> starts fresh process.
  Effects: Two-write completion boundary; partial file possible.
  Reset and error: Sidecar failure reports structured error after audio may exist; retry starts fresh.
  Code: `scripts/engines/copyspeech-edge.py:12-64`; `scripts/engines/copyspeech-edge.py:88-144`.
  Docs: `docs/features/engines/flows.md:208-257` (request flow covers service failure, not two-write completion boundary).

### Input

#### IN-01 Copy feedback discriminator

Status: partial.
Initial state: No notice requested.
Transitions:

- Text [off] -> raw clipboard-change only.
- Text [on, decision false] -> notice request even for a <50 ms bounce with unchanged memory, including just after consumption.
- Effective HUD -> positions and forwards window duration; missing window -> warns but still emits; delivery failure -> logs.
- Match -> speech instead; no notice cancellation here.
  Effects: Notice request is issued on every false decision, not only a first copy.
  Reset and error: Missing window warns but still emits; delivery failure logs; docs imply a first copy, not every false result.
  Code: `src-tauri/src/clipboard/mod.rs:118-147`; `src-tauri/src/clipboard/mod.rs:204-231`; `src-tauri/src/clipboard/mod.rs:252-288`; `src-tauri/src/hud.rs:535-563`; `src/lib/composables/use-hud-events.ts:80-84`.
  Docs: `docs/features/trigger/states.md:49-57`; `docs/features/trigger/flows.md:49-60`.

#### IN-02 Consumed pair delivery

Status: partial.
Initial state: Armed.
Transitions:

- Match [raw equality] -> consumed before cleanup.
- Sanitized length over cap -> truncation notice then speech request.
- Zero cap -> empty; whitespace-only prefix -> can extend through next token; unbroken word -> can split.
- Raw UTF-16 size -> independently gates DoubleCopy metadata.
- Emit result ignored; IPC rejection -> logged; no rearm on delivery failure.
- Matched double copy -> emits speak-request with trigger [raw text within text cap] regardless of companion presence.
  Effects: Docs trigger states own the pair memory.
  Reset and error: No rearm on delivery failure; IPC rejection logged; docs omit cap exceptions.
  Code: `src-tauri/src/clipboard/mod.rs:145-218`; `src-tauri/src/clipboard/mod.rs:299-348`; `src/routes/layout-startup.ts:57-73`.
  Docs: `docs/features/trigger/flows.md:66-70`; `docs/features/trigger/flows.md:105-110`; `docs/features/trigger/data.md:61-63`; `docs/features/trigger/states.md:32-57`.
  Note: Canonical for matched-pair -> speak-request emission. The bridge-side trigger session that follows is BR-18.

#### IN-03 Windows listener ownership

Status: partial.
Initial state: Thread-local context absent.
Transitions:

- Start -> install context before module/class/window/listener setup; success -> pump.
- Update [context and readable Unicode] -> dispatch, else -> drop.
- Destroy -> post quit.
- Loop exit -> remove listener and destroy window best effort.
  Effects: Context is thread-local and required for dispatch.
  Reset and error: Setup failures return; registration failure destroys window; no rebuild; docs omit teardown and context gate.
  Code: `src-tauri/src/clipboard/win32.rs:135-167`; `src-tauri/src/clipboard/win32.rs:173-254`; `src-tauri/src/clipboard/win32.rs:31-79`.
  Docs: `docs/features/trigger/states.md:161-165`; `docs/features/trigger/README.md:103-106`.

#### IN-04 Pasteboard cursor

Status: partial.
Initial state: Snapshot current count, not current text.
Transitions:

- Tick [equal] -> skip; [changed] -> advance cursor before read, forward only nonempty string.
- Missing data -> consumes bump; multiple writes between ticks -> can collapse to one latest read.
- No retry until another bump; restart -> reseeds.
  Effects: Cursor advances before read; missing data consumes the bump.
  Reset and error: No retry until another bump; restart reseeds; docs omit startup and sampling loss.
  Code: `src-tauri/src/clipboard/macos.rs:25-35`; `src-tauri/src/clipboard/macos.rs:55-80`.
  Docs: `docs/features/trigger/README.md:103-107`; `docs/features/trigger/states.md:161-165`.

#### IN-05 Fallback deduplication

Status: partial.
Initial state: None after watch spawn failure.
Transitions:

- Tick [new text] -> remember before dispatch even if listening off.
- Tick [same] -> skip.
- Tick [empty, no MIME or read failure] -> clear only transport memory.
- Next equal text -> may pass to still-armed detector.
  Effects: Deduplication memory is transport-only.
  Reset and error: Empty/no-MIME/read failure clears only transport memory; docs note non-text but not transient error or disabled-state cursor advancement.
  Code: `src-tauri/src/clipboard/wayland.rs:30-55`; `src-tauri/src/clipboard/wayland.rs:145-173`; `src-tauri/src/clipboard/mod.rs:118-147`.
  Docs: `docs/features/trigger/flows.md:228-234`; `docs/features/trigger/flows.md:248-252`; `docs/features/trigger/states.md:61-62`.

#### IN-06 Application write feedback

Status: undocumented.
Initial state: OS contents arbitrary.
Transitions:

- History/onboarding write [platform accepts] -> clipboard replaced.
- Subsequent observed text -> ordinary trigger input, no origin exclusion.
- Windows -> empties before setting; macOS -> clears before setting; so later failure need not restore old content; Linux -> copy maps errors.
- Next write -> replaces.
  Effects: Feedback is conditional on OS delivery, not a guaranteed pair.
  Reset and error: Later failure need not restore old content; Linux copy maps errors.
  Code: `src-tauri/src/commands/history.rs:300-310`; `src-tauri/src/commands/onboarding.rs:207-227`; `src-tauri/src/clipboard/mod.rs:61-91`; `src-tauri/src/clipboard/win32.rs:84-130`; `src-tauri/src/clipboard/macos.rs:40-50`; `src-tauri/src/clipboard/wayland.rs:59-65`; `src-tauri/src/clipboard/mod.rs:101-147`.
  Docs: `docs/features/trigger/README.md:32-44`; `docs/features/trigger/flows.md:83-90` (the cited docs describe external input, not application write-back).

#### IN-07 Layout input subscription lifetime

Status: partial.
Initial state: Both handles null.
Transitions:

- Mount [desktop main] -> open-play subscribed before config/history -> speak-request subscribed later.
- Open [not home/onboarding/dirty] -> navigate home; speech -> queued IPC.
- Early setup rejection -> can prevent later subscription; speech setup/invoke errors -> logged.
- Destroy -> marks dead, awaits history stop then unsubscribes; late installs -> self-remove.
  Effects: No replay; readiness is split.
  Reset and error: Late installs self-remove; errors logged; docs omit split readiness and teardown.
  Code: `src/routes/layout-startup.ts:14-89`; `src-tauri/src/tray.rs:425-435`.
  Docs: `docs/features/trigger/flows.md:93-109`; `docs/features/trigger/flows.md:210-214`.

#### IN-08 Listening replica convergence

Status: undocumented.
Initial state: True, no error, loading false.
Transitions:

- Imports ready or config-changed -> fetch runtime bit.
- Toggle [IPC ready] -> invert local snapshot, commit and clear error on success; failure -> retains bit and records error.
- Without IPC -> mutate locally; import failure -> swallowed; fetch failure -> logs only.
- Tray toggle and native reset -> do not themselves emit this sync event.
  Effects: Loading never enters true; overlapping replies are unsequenced.
  Reset and error: Failure retains bit and records error; stale view possible until refresh; docs distinguish saved/runtime, not replica.
  Code: `src/lib/stores/listening-store.svelte.ts:13-95`; `src/lib/components/quick-settings.svelte:78-98`; `src-tauri/src/tray.rs:308-316`; `src-tauri/src/tray.rs:359-365`; `src-tauri/src/commands/config.rs:54-80`; `src-tauri/src/commands/config.rs:402-410`; `src-tauri/src/commands/config.rs:447-461`.
  Docs: `docs/features/trigger/states.md:82-93`; `docs/operations/config.md:117-119` (operations now names Settings).

#### IN-09 Shortcut capture draft

Status: partial.
Initial state: Idle.
Transitions:

- Click [enabled] -> focus/capture.
- Modifier alone or ordinary key without modifiers -> stays capturing, suppresses default.
- Escape/blur -> idle unchanged; Delete/Backspace or clear -> disable without erasing shortcut.
- Modified nonmodifier -> normalized draft and idle.
  Effects: Parser may later reject; inline `errors.hotkey` branch is latent.
  Reset and error: Escape/blur leaves unchanged; docs overstate any nonmodifier.
  Code: `src/lib/components/hotkey-capture.svelte:12-18`; `src/lib/components/hotkey-capture.svelte:41-107`; `src/lib/components/hotkey-capture.svelte:121-134`; `src/lib/components/settings/hotkey-settings.svelte:16-46`; `src-tauri/src/hotkey.rs:103-123`.
  Docs: `docs/features/trigger/states.md:130-135`; `docs/operations/config.md:118-119`.

#### IN-10 Binding loss and error retention

Status: partial.
Initial state: No error.
Transitions:

- Register [unregister fails] -> records failure even for disable, OS state uncertain.
- Register [removed then parse/bind fails] -> no old binding restored.
- Success including skip -> clears error.
- Reads -> do not consume; remount -> can toast again; query failure -> treated as none.
- Press -> checks effective enabled, not shortcut identity.
- Reset -> does not unregister; next effective change/start -> retries.
  Effects: Error is retained across reads; docs omit removal failure.
  Reset and error: Success clears error; unregister/parse/bind failure retains error; reset does not unregister.
  Code: `src-tauri/src/hotkey.rs:12-95`; `src-tauri/src/main.rs:214-223`; `src-tauri/src/commands/config.rs:353-374`; `src-tauri/src/commands/config.rs:219-226`; `src/lib/components/settings-page.svelte:243-252`.
  Docs: `docs/features/trigger/states.md:117-135`; `docs/features/trigger/flows.md:158-184`.

#### IN-11 Tray reachability transaction

Status: partial.
Initial state: Unavailable.
Transitions:

- Build [visible success] -> available; existing config + minimized + available -> permits hidden start.
- Menu/state construction errors -> propagate unlike icon build/visibility failures.
- Hide tray -> show main; enable missing -> error.
- Save/reset persistence failure -> attempts visibility rollback, not window rollback; rollback can fail.
- Close [MinimizeToTray and configured visible and available] -> hide else exit.
- macOS second instance -> cycles configured tray visibility best effort without updating availability.
  Effects: Tray availability is a transaction precondition for hidden start and close-to-tray.
  Reset and error: Save/reset failure attempts visibility rollback only; rollback can fail; docs omit transaction and recovery.
  Code: `src-tauri/src/main.rs:159-190`; `src-tauri/src/tray.rs:320-341`; `src-tauri/src/tray.rs:394-424`; `src-tauri/src/tray.rs:445-499`; `src-tauri/src/commands/config.rs:25-55`; `src-tauri/src/commands/config.rs:313-335`; `src-tauri/src/main.rs:250-254`.
  Docs: `docs/features/trigger/flows.md:208-214`; `docs/features/trigger/data.md:66-68`; `docs/operations/config.md:117-118`.
  Note: Primary for tray availability; DT-04 maps here.

#### IN-12 Tray action eligibility and icon cache

Status: partial.
Initial state: Playback bits false, applied pair absent, Stop disabled.
Transitions:

- Webview IPC -> replace bits.
- Refresh [tray exists] -> paused/error before playing before listening before idle.
- Theme change -> reevaluates; changed pair -> cached only on success.
- Synthesis alone -> enables Stop but does not select playing; any playback bit -> also enables.
- Stop -> abort, not listening reset.
- IPC/scheduling/icon errors -> log; enable failure ignored; next refresh retries native projection.
  Effects: Explicit `IconState`/`IconTheme`, inferred synchronization; synthesis busy bit comes from SY-05.
  Reset and error: Errors log; next refresh retries; docs leave busy and precedence unspecified.
  Code: `src/lib/components/global-player.svelte:10-18`; `src-tauri/src/tray.rs:52-79`; `src-tauri/src/tray.rs:115-137`; `src-tauri/src/tray.rs:180-192`; `src-tauri/src/tray.rs:253-306`; `src-tauri/src/tray.rs:338-366`; `src-tauri/src/tray.rs:415-422`.
  Docs: `docs/features/trigger/README.md:94-96`; `docs/features/trigger/flows.md:197-212`.
  Note: Secondary for the synthesis busy bit (SY-05 is canonical); IN-12 owns tray precedence and the icon pair.

#### IN-13 Menu check projection

Status: undocumented.
Initial state: Built from runtime flag and locale.
Transitions:

- Toggle [native] -> store inverse then refresh and apply labels.
- Save/reset -> reapply saved locale plus runtime check.
- Sequential fallible setters -> can stop before check or after partial update; caller logs without reverting flag; next apply can repair.
  Effects: Partial projection is possible; docs omit it.
  Reset and error: Caller logs without reverting flag; next apply can repair.
  Code: `src-tauri/src/tray.rs:328-341`; `src-tauri/src/tray.rs:308-316`; `src-tauri/src/tray_labels.rs:75-93`; `src-tauri/src/commands/config.rs:54-60`; `src-tauri/src/commands/config.rs:402-409`.
  Docs: `docs/features/trigger/flows.md:197-200`; `docs/features/trigger/flows.md:214-214`.

### Settings and profiles

#### CF-01 Disk projection

Status: partial.
Initial state: Unread.
Transitions:

- Read [parseable] -> normalized, migrated, rate-clamped and stamped memory.
- Parse failure -> warns and processes defaults; read failure -> returns defaults.
- Save [default global or profile post-process] -> omit respective block.
- Direct write -> directory/serialization/write errors propagate without atomic recovery.
  Effects: Load and migrations are described, but not exact disk equivalence.
  Reset and error: Parse failure warns and defaults; read failure defaults; write errors propagate with no atomic recovery.
  Code: `src-tauri/src/config/mod.rs:371-425`; `src-tauri/src/config/mod.rs:448-467`.
  Docs: `docs/operations/config.md:48-62`; `docs/features/settings-profiles/states.md:18-36`.

#### CF-02 Save and reset compensation

Status: partial.
Initial state: Current tray/config.
Transitions:

- Commit [visibility changes] -> sync tray before autostart-wrapped save/delete.
- Reset [missing file] -> successful deletion equivalent.
- Persistence failure -> attempts tray restoration; rollback error can compound failure.
- Successful UI reset -> reloads then routes to onboarding; rejection -> shows error.
  Effects: Compensation is attempted on persistence failure.
  Reset and error: Rollback error can compound failure; rejection shows error; docs' happy paths omit compensation and navigation.
  Code: `src-tauri/src/commands/config.rs:17-62`; `src-tauri/src/commands/config.rs:314-351`; `src/lib/components/settings/import-export-settings.svelte:148-157`.
  Docs: `docs/features/settings-profiles/flows.md:45-65`; `docs/features/settings-profiles/flows.md:89-100`.

#### CF-03 Settings draft

Status: partial.
Initial state: Loading.
Transitions:

- Get [success] -> independent baseline and draft.
- Edit -> dirty; cancel -> restores baseline.
- Save [draft] -> IPC then clone current draft, apply font and reload.
- Load error -> records error; save failure -> reports and retains draft.
  Effects: Draft and baseline are independent; dirty diagram omits reload and error handling.
  Reset and error: Cancel restores baseline; load records error; save failure retains draft.
  Code: `src/lib/components/settings-page.svelte:177-230`; `src/lib/components/settings-page.svelte:241-256`.
  Docs: `docs/features/settings-profiles/states.md:18-38`.

#### CF-04 Voices reconciliation

Status: partial.
Initial state: Loaded draft.
Transitions:

- Save [config present] -> snapshot sent becomes baseline; later edits remain dirty.
- External change [dirty] -> skip reload; failure -> reports.
- Cancel -> restores page copy only.
  Effects: In-flight edits remain dirty; external changes are skipped while dirty.
  Reset and error: Failure reports; cancel restores the page copy only.
  Code: `src/routes/voices/+page.svelte:33-105`.
  Docs: `docs/features/settings-profiles/flows.md:45-65` (save sequence omits in-flight edits and external changes).

#### CF-05 Autosave ownership

Status: partial.
Initial state: No timer.
Transitions:

- Sync [dirty + experimental + auto] -> hide bar, replace pending callback and arm 800 ms.
- Manual mode -> clears pending and shows bar; clean -> clears both.
- Expiry or destroy flush -> consume before async save, no helper retry on failure.
  Effects: A single pending callback is replaced, not queued.
  Reset and error: Manual/clean clears timers; flush consumes before save; no retry on failure; delay documented, teardown and mode changes missing.
  Code: `src/lib/stores/auto-save.svelte.ts:1-66`; `src/lib/components/settings-page.svelte:209-220`; `src/lib/components/settings-page.svelte:253-256`; `src/routes/voices/+page.svelte:70-105`.
  Docs: `docs/features/settings-profiles/flows.md:78-88`.

#### CF-06 Optimistic profile selection

Status: partial.
Initial state: Current id.
Transitions:

- Create/duplicate/import or confirmed delete -> append or filter then select locally (delete uses first/default).
- Switch [known] -> mirror, persist, prewarm, notify.
- Unknown id -> silently tolerated by manager until full save; other errors -> logged without local rollback.
  Effects: Backend rejection does not prevent local selection.
  Reset and error: Unknown id tolerated until full save; errors logged without rollback.
  Code: `src/lib/components/engine/profile-manager.svelte:614-631`; `src/lib/components/engine/profile-manager.svelte:669-724`; `src-tauri/src/commands/tts/profiles.rs:6-25`.
  Docs: `docs/features/settings-profiles/flows.md:67-88`.

#### CF-07 Engine change and voice refresh

Status: undocumented.
Initial state: Selected profile.
Transitions:

- Change [valid index] -> reset options, apply local noncustom preset or for a non-local engine, replace a voice it does not list with its first voice or empty.
- Refresh [not busy for engine] -> replace list and clear error; failure -> retains list and records error.
- Background refresh -> suppresses toast; finally -> releases guard.
  Effects: A change writes the profile and `tts.active_backend`; a foreground refresh shows a toast.
  Reset and error: Failure retains list and records error; finally releases guard.
  Code: `src/lib/components/engine/profile-manager.svelte:404-445`; `src/lib/components/engine/profile-manager.svelte:601-664`.
  Docs: `docs/features/engines/data.md:90-110`; `docs/features/engines/data.md:135-150`.

#### CF-08 Settings import

Status: partial.
Initial state: Closed.
Transitions:

- Open -> clear input/error.
- Submit [nonblank] -> parse, check ten sections, validate via IPC.
- Success -> replace draft and close, eligible for autosave.
- Syntax/missing/validation errors -> remain editable; finally -> clear busy.
  Effects: Imported draft enters the shared autosave path (CF-05).
  Reset and error: Errors remain editable; finally clears busy; save-only wording misses shared autosave path.
  Code: `src/lib/components/settings/import-export-settings.svelte:49-53`; `src/lib/components/settings/import-export-settings.svelte:81-147`; `src/lib/components/settings-page.svelte:209-230`.
  Docs: `docs/features/settings-profiles/flows.md:101-106`.
  Note: Secondary for autosave eligibility; CF-05 is canonical.

#### CF-09 Profile import

Status: partial.
Initial state: Import drawer.
Transitions:

- Submit [valid shape and allowed tags] -> normalize; duplicate id -> generate replacement; append, select and close.
- Empty, malformed or invalid input -> inline error; retry -> clears it.
  Effects: Normalization named; collision branch absent from docs.
  Reset and error: Inline error; retry clears it.
  Code: `src/lib/components/engine/profile-export-dialog.svelte:77-113`; `src/lib/components/engine/profile-validation.ts:53-121`; `src/lib/components/engine/profile-manager.svelte:701-710`.
  Docs: `docs/features/settings-profiles/flows.md:101-106`.

#### CF-10 JSON export lifecycle

Status: partial.
Initial state: Idle.
Transitions:

- Open [draft/profile] -> settings snapshot or reactive schema-3 profile JSON.
- Copy -> clipboard status.
- Download [picker returns path] -> busy, `save_text_file`, success/error then idle.
- Cancel -> skips write; picker itself -> outside write catch.
  Effects: Payload covered, not picker lifecycle.
  Reset and error: Cancel skips write; picker is outside the write catch.
  Code: `src/lib/components/settings/import-export-settings.svelte:43-80`; `src/lib/components/engine/profile-export-dialog.svelte:36-76`.
  Docs: `docs/features/settings-profiles/data.md:107-110`; `docs/features/settings-profiles/flows.md:101-106`.

#### CF-11 Effects editor and preview

Status: undocumented.
Initial state: Unresolved.
Transitions:

- Mount [both flags] -> editor; otherwise or lookup failure -> redirect home.
- Load -> active effect or none.
- Change [config] -> optimistic selection, profile enabled iff non-none, immediate full save; errors -> report without rollback.
- Preview [Tauri and idle] -> `speak_now`; finally -> unlock even on failure, not playback completion.
  Effects: Playback gate can mask saved choice.
  Reset and error: Lookup failure redirects home; errors report without rollback; unlock is on failure of the call, not playback completion.
  Code: `src/routes/effects/+page.svelte:8-25`; `src/lib/components/effects-page.svelte:20-75`; `src/lib/effects-gate.ts:13-21`; `src/routes/+layout.svelte:149-159`.
  Docs: `docs/operations/config.md:53-60` (writer listed, no preview lifecycle).

#### CF-12 Footer availability

Status: undocumented.
Initial state: Unknown.
Transitions:

- Probe [not checking and forced or TTL elapsed] -> checking, timestamp before IPC.
- Result -> available/unavailable; rejection -> error; subsequent eligible probe -> retries.
- Force -> cannot supersede in-flight check; listening -> affects display separately.
  Effects: Explicit TS `AvailabilityStatus` union; daemon states are not footer states.
  Reset and error: Rejection yields error; eligible probe retries; force cannot supersede in-flight check.
  Code: `src/lib/components/layout/app-footer.svelte:35-105`; `src-tauri/src/commands/tts/health.rs:99-122`; `src-tauri/src/commands/tts/health.rs:466-518`.
  Docs: `docs/features/engines/states.md:19-61`.

#### CF-13 Setup test arbitration

Status: undocumented.
Initial state: Idle.
Transitions:

- Test [no test/install/dialog] -> testing, capture revision.
- Dirty cloud -> saves first; save rejection -> clears current test and reports.
- Local -> runs one-shot clip and checks audio shape; others -> use config probe.
- Current result -> success/fail with message; exception -> fail; stale/destroyed -> ignored; finally -> release active slot.
  Effects: No UI test ownership diagram; probe classification is SY-13's.
  Reset and error: Save rejection clears current test; stale/destroyed ignored; finally releases slot.
  Code: `src/lib/components/engine/engine-setup.svelte:116-156`; `src-tauri/src/commands/tts/health.rs:206-240`; `src-tauri/src/commands/tts/health.rs:262-324`.
  Docs: `docs/features/engines/states.md:19-61`.
  Note: Secondary for probe classification; SY-13 is canonical.

#### CF-14 First-run routing and probe

Status: undocumented.
Initial state: Startup.
Transitions:

- `config_exists` [false and alive] -> onboarding; IPC error -> logs.
- Status [existing] -> configured engine, else recommended; failure -> Kale fallback.
- Installer probe unknown -> disables primary; failure -> counts as absent, reprobe on mount.
  Effects: Config existence decides routing; the installer probe gates only the primary button.
  Reset and error: IPC error logs; status failure falls back to Kale; probe failure counts absent and reprobes on mount.
  Code: `src/routes/layout-startup.ts:39-50`; `src-tauri/src/commands/onboarding.rs:77-105`; `src/routes/onboarding/+page.svelte:53-114`; `src/routes/onboarding/+page.svelte:360-364`.
  Docs: `docs/operations/config.md:48-62`.

#### CF-15 Onboarding completion

Status: partial.
Initial state: Choice ready.
Transitions:

- Primary [missing] -> install without CUDA.
- Settled zero once or no install needed -> saving.
- Parse engine and pick first matching profile, set id/backend before save, prewarm then companion step or home.
- Nonzero -> does not advance; restart -> resets handled flag.
- Unknown/missing profile or save failure -> reports, releases busy; no memory rollback shown.
  Effects: Additional active-id writer beyond the selection list.
  Reset and error: Nonzero does not advance; restart resets handled flag; save failure reports and releases busy.
  Code: `src/routes/onboarding/+page.svelte:115-178`; `src-tauri/src/commands/onboarding.rs:109-166`.
  Docs: `docs/operations/config.md:53-60`; `docs/features/settings-profiles/states.md:40-44`.

#### CF-16 Installation detection

Status: partial.
Initial state: Unknown.
Transitions:

- Query [canonical] -> uv discovery, Edge PATH, Kokoro manifest plus model and voices, most others manifest plus project.
- Missing -> false and empty voices; installed -> read manifest voices.
- Unknown -> rejects; reload -> recomputes, not proof of synthesis.
  Effects: Missing-files shorthand hides different predicates.
  Reset and error: Unknown rejects; reload recomputes.
  Code: `src-tauri/src/commands/install.rs:1178-1205`; `src/lib/components/engine/install-dialog.svelte:64-109`.
  Docs: `docs/features/install-and-updates/states.md:45-53`.

#### CF-17 Installer supervision

Status: partial.
Initial state: Resolved target.
Transitions:

- Launch [Windows] -> external console; otherwise -> streamed (explicit Rust `InstallOutput` enum, not lifecycle).
- Console marker -> can settle before process exit; exit -> drains remaining marker.
- Hard cap -> kills tree; streamed -> also watches silence.
- Launch error -> propagates; zero -> clears unsupported flag and requests prewarm if config present, otherwise retry manually.
  Effects: Not uniformly streamed.
  Reset and error: Hard cap kills tree; launch errors propagate; nonzero waits for manual retry.
  Code: `src-tauri/src/commands/install.rs:57-65`; `src-tauri/src/commands/install.rs:271-332`; `src-tauri/src/commands/install.rs:615-646`; `src-tauri/src/commands/install.rs:763-807`.
  Docs: `docs/features/install-and-updates/flows.md:80-90`.

#### CF-18 Run and voice settlement

Status: undocumented.
Initial state: No run.
Transitions:

- Start [engine idle] -> running, initialize listener.
- STEP/DONE/ERROR voice markers -> installing/done/failed.
- Terminal event -> finalizes unresolved voices by exit zero; launch failure -> −1.
- Listener failure -> resets started, not running.
- Single retry -> marks pending without fresh start; invocation failure -> only reports, can leave pending.
  Effects: No per-voice or listener state in docs.
  Reset and error: Listener failure resets started only; invocation failure can leave pending.
  Code: `src/lib/stores/install-store.svelte.ts:26-136`; `src/lib/components/engine/install-dialog.svelte:159-174`.
  Docs: `docs/features/install-and-updates/states.md:45-53`.

#### CF-19 Primary model installation

Status: partial.
Initial state: Provisioning.
Transitions:

- Model [hash matches] -> wrapper/smoke stage -> manifest after smoke.
- Missing/mismatched model or smoke failure -> interrupts normal sequence; rerun needed, no transactional cleanup assumed.
- Kale -> on both shells; tiny-voca -> shell comparison.
  Effects: Manifest is written after smoke; checksum noted, not completion boundary.
  Reset and error: Failure interrupts; rerun needed; no transactional cleanup assumed.
  Code: `scripts/install-engine.ps1:104-179`; `scripts/install-engine.sh:125-203`; `scripts/install-engine.sh:244-305`.
  Docs: `docs/features/install-and-updates/flows.md:80-88`; `docs/operations/local-setup.md:76-87`.

#### CF-20 Uninstall scope

Status: partial.
Initial state: Confirmation.
Transitions:

- Accept [idle, known, not shared uv] -> streamed removal.
- Missing directory -> done; normal -> remove tree; keep-models branch -> removes project leaves only (script-only, latent from UI).
- Removal failure -> incomplete/retry; profile removal -> manual.
- Launch rejection -> settles failed.
  Effects: Windows binding not runtime verified; argument concern documented, cleanup modes omitted.
  Reset and error: Failure incomplete/retry; profile removal manual; launch rejection settles failed.
  Code: `src/lib/components/engine/install-dialog.svelte:145-158`; `src-tauri/src/commands/install.rs:846-865`; `scripts/uninstall-engine.ps1:92-129`; `scripts/uninstall-engine.sh:89-121`.
  Docs: `docs/features/install-and-updates/flows.md:80-90`.

#### CF-21 Update check feedback

Status: partial.
Initial state: Idle.
Transitions:

- Mount [config read fails] -> default enabled.
- Check [enabled and not checking] -> checking then available flag or mapped error, finally -> release.
- Manual return [no available flag] -> sets three-second current flag even after caught error; five-second error -> outranks it.
- Destroy -> clears timers/listener.
  Effects: Diagram treats overlapping flags as exclusive; they are not.
  Reset and error: Mapped error; error outranks current flag for five seconds; destroy clears timers/listener.
  Code: `src/lib/components/update-checker.svelte:43-142`; `src/lib/components/update-checker.svelte:183-209`.
  Docs: `docs/features/install-and-updates/flows.md:22-50`; `docs/features/install-and-updates/states.md:14-43`.

#### CF-22 Update installation progress

Status: partial.
Initial state: Available.
Transitions:

- Click [enabled and idle] -> installing, recheck.
- No manifest -> return without clearing availability.
- Started -> resets bytes; chunks [known length] -> rounded percent capped at 100, unknown -> stays preparing.
- Success -> relaunches; exception -> shows error; finally -> clear installing and progress, permitting retry.
  Effects: Recheck documented; disappearing release and unknown length missing.
  Reset and error: Exception shows error; finally clears flags for retry.
  Code: `src/lib/components/update-checker.svelte:143-209`.
  Docs: `docs/features/install-and-updates/flows.md:52-60`; `docs/features/install-and-updates/states.md:14-41`.

### Desktop

#### DT-01 Startup data veto

Status: partial.
Initial state: Cold.
Transitions:

- Launch [config then history missing or deserializable] -> admitted.
- Directory, other read failure or invalid data -> native dialog, log and exit 1 before builder; repair then relaunch.
  Effects: `StartupDataError` is explicit, not a phase.
  Reset and error: Dialog, log, exit 1 before builder; repair then relaunch.
  Code: `src-tauri/src/main.rs:61-68`; `src-tauri/src/startup_data_guard.rs:18-30`; `src-tauri/src/startup_data_guard.rs:57-128`.
  Docs: `docs/features/history-cache/data.md:99-105` (history loader fallback does not describe the earlier veto).

#### DT-02 IPC publication barrier

Status: undocumented.
Initial state: No windows.
Transitions:

- Setup [config sampled before migration] -> managed services and tray -> configured windows -> hooks and visibility -> prewarm thread -> control server start -> clipboard listener thread -> playback listeners.
- Window build errors -> propagate; hotkey and bridge failures -> log and continue.
  Effects: No JS-ready acknowledgement in this sequence.
  Reset and error: Window build errors propagate; hotkey/bridge failures log and continue.
  Code: `src-tauri/src/main.rs:88-119`; `src-tauri/src/main.rs:130-191`; `src-tauri/src/main.rs:193-242`; `src-tauri/src/main.rs:364-366`.
  Docs: `docs/architecture/c4-containers.md:70-72` (container responsibilities only; creation and listener ordering absent).

#### DT-03 Second launch and reopen

Status: undocumented.
Initial state: Primary running.
Transitions:

- Plugin callback [any args, cwd ignored] or Reopen [macOS] -> recover tray on Mac, unminimize/show/focus main and emit open-play.
- Listener [outside Play/onboarding and no unsaved changes] -> Play; otherwise -> preserve route.
- Missing window or failed emit -> no retry until another activation.
  Effects: Reopen reuses main-window show/focus; DT-04 owns visibility.
  Reset and error: Missing window/failed emit has no retry until another activation.
  Code: `src-tauri/src/main.rs:250-254`; `src-tauri/src/main.rs:371-376`; `src-tauri/src/tray.rs:425-435`; `src/routes/layout-startup.ts:28-36`.
  Docs: `docs/architecture/c4-containers.md:70-71` (no activation protocol).
  Note: Secondary for main-window visibility; DT-04 is canonical.

#### DT-04 Main window lifetime

Status: undocumented.
Initial state: Unpresented.
Transitions:

- Setup [existing config AND start minimized AND tray available] -> hidden, else -> shown.
- CloseRequested -> prevent default; [explicit `CloseBehavior::MinimizeToTray` and tray available] -> hide, else -> exit even with HUD.
- Show -> reverses hide; native failures -> ignored.
- Missing tray -> forces visible fallback.
  Effects: Tray availability precondition is IN-11's transaction; no visibility truth table in docs.
  Reset and error: Native failures ignored; missing tray forces visible fallback.
  Code: `src-tauri/src/main.rs:161-191`; `src-tauri/src/tray.rs:139-145`; `src-tauri/src/tray.rs:403-419`; `src-tauri/src/tray.rs:425-475`.
  Docs: `docs/architecture/c4-containers.md:70-71`.
  Note: Secondary for tray availability (IN-11 canonical); DT-04 canonical for window visibility; DT-03 maps here.

#### DT-05 Exit cleanup

Status: partial.
Initial state: Running.
Transitions:

- `RunEvent::Exit` [not hide] -> shutdown pooled daemons then request blocking volume restore -> return.
- Crash -> bypasses hook; next startup -> checks duck journal.
  Effects: Explicit event, no completion state; bounded acknowledgement wait can expire.
  Reset and error: Bounded wait can expire; crash bypasses hook and next startup checks the duck journal; docs' separate resource descriptions omit ordering.
  Code: `src-tauri/src/main.rs:228-231`; `src-tauri/src/main.rs:366-370`; `src-tauri/src/audio_duck.rs:162-179`; `src-tauri/src/audio_duck.rs:427-439`.
  Docs: `docs/features/engines/states.md:50-52`; `docs/features/engines/states.md:90-92`; `docs/features/playback/data.md:90-93`.

#### DT-06 Layout readiness

Status: undocumented.
Initial state: Unmounted.
Transitions:

- Mount [web] -> bypass; [HUD label on wrong path] -> replace route; HUD -> skips main setup.
- Main -> subscribes open-play -> sync config -> probe config existence [missing and alive] -> request onboarding; then history and queued speech listeners.
- Config probe and speak-listener errors -> logged, an open-play `listen` rejection is not caught there; destroy -> marks dead, removes subscriptions including late arrivals.
  Effects: Not an atomic ready flag.
  Reset and error: Destroy marks dead and removes subscriptions including late arrivals.
  Code: `src/routes/+layout.svelte:38-61`; `src/routes/+layout.svelte:117-145`; `src/routes/layout-startup.ts:15-87`.
  Docs: `docs/architecture/c4-containers.md:70-71` (page list lacks partial readiness and teardown).

#### DT-07 Helper parent lifetime

Status: undocumented.
Initial state: Unarmed Linux command.
Transitions:

- Spawn [pre_exec prctl succeeds] -> armed wl-paste, pactl or paplay.
- Spawning thread death -> kernel sends SIGTERM, not guaranteed reap.
- prctl error -> fails spawn; new child -> needs fresh guard.
- paplay -> also kills on drop.
  Effects: Thread lifetime is the guard; transport descriptions omit it.
  Reset and error: prctl error fails spawn; new child needs fresh guard.
  Code: `src-tauri/src/child_guard.rs:1-26`; `src-tauri/src/clipboard/wayland.rs:94-110`; `src-tauri/src/audio_route.rs:74-113`; `src-tauri/src/bluetooth.rs:60-80`.
  Docs: `docs/features/trigger/states.md:137-155`; `docs/features/playback/data.md:95-97`.

#### DT-08 Login registration transaction

Status: partial.
Initial state: Saved flag.
Transitions:

- Config save/reset [changed] -> apply OS registration then persist; unchanged -> persist only.
- Registration failure -> stops save.
- Persistence failure -> registers old flag; double failure -> returns combined error, possible drift.
  Effects: Windows Run value, Linux quoted desktop Exec preferring APPIMAGE, Mac LaunchAgent.
  Reset and error: Registration failure stops save; persistence failure restores old flag; double failure may drift.
  Code: `src-tauri/src/commands/config.rs:30-45`; `src-tauri/src/commands/config.rs:313-329`; `src-tauri/src/autostart.rs:49-73`; `src-tauri/src/autostart.rs:255-299`; `src-tauri/src/autostart.rs:335-354`; `src-tauri/src/autostart.rs:579-608`; `src-tauri/src/autostart.rs:667-695`.
  Docs: `docs/features/install-and-updates/README.md:82-88` (platform matrix omits rollback).

#### DT-09 Legacy login migration

Status: partial.
Initial state: Unchecked.
Transitions:

- Startup [enabled and non-dev] -> inspect installed locations.
- Matching old registration and no new one -> migrate; foreign paths, existing replacement or Mac stub -> unchanged.
- Error -> warns, startup continues; guards -> re-evaluated next launch.
  Effects: Migration gates look at installed locations.
  Reset and error: Error warns and continues; guards re-evaluated next launch.
  Code: `src-tauri/src/main.rs:99-104`; `src-tauri/src/autostart.rs:102-142`; `src-tauri/src/autostart.rs:367-397`; `src-tauri/src/autostart.rs:610-612`; `src-tauri/src/autostart.rs:647-665`.
  Docs: `docs/features/install-and-updates/README.md:35-36` (registration mentioned, not migration gates).

#### DT-10 HUD anchor dispatch

Status: partial.
Initial state: Unconfigured Linux HUD.
Transitions:

- Startup [supported Wayland] -> layer surface.
- Position request [GTK main thread] -> apply directly, else dispatch and wait on channel.
- Success -> ends positioning; dispatch/drop/apply failure -> coordinate fallback.
- Later shows -> re-evaluate.
  Effects: No receive timeout.
  Reset and error: Failure falls back to coordinates; no receive timeout; dispatch and blocking failure edges missing from docs.
  Code: `src-tauri/src/hud_layershell.rs:36-66`; `src-tauri/src/hud_layershell.rs:109-134`; `src-tauri/src/hud.rs:125-206`.
  Docs: `docs/features/captions-hud/states.md:52-59`; `docs/architecture/c4-containers.md:120-123`.

#### DT-11 HUD subscription ownership

Status: undocumented.
Initial state: Empty disposer list.
Transitions:

- Setup [Tauri] -> sequentially subscribed including caption and stop.
- Failure -> logs, potentially partial; cleanup -> drains list and marks destroyed; late completed setup -> checks destruction.
- Fresh mount -> gets new ownership.
  Effects: Content states omit listener races.
  Reset and error: Failure logs, potentially partial; cleanup drains list and marks destroyed.
  Code: `src/lib/composables/use-hud-events.ts:14-35`; `src/lib/composables/use-hud-events.ts:86-116`; `src/lib/components/hud-overlay.svelte:81-95`; `src/lib/composables/use-hud-events.ts:44-48`; `src/lib/components/hud-overlay.svelte:27-27`.
  Docs: `docs/features/captions-hud/states.md:65-79`.

#### DT-12 HUD timers

Status: partial.
Initial state: Timers empty.
Transitions:

- Synthesis [no interval] -> start elapsed updates; synthesis ends -> clear.
- Clipboard [not visible or synthesizing and no timer] -> arm duration + 200 ms -> clear toast and slot.
- Another copy while armed -> does not directly restart timeout.
- Unmount -> clears both.
  Effects: Toast trigger documented, timer ownership missing.
  Reset and error: Unmount clears both; another copy does not directly restart timeout.
  Code: `src/lib/stores/hud-store.svelte.ts:297-301`; `src/lib/components/hud-overlay.svelte:34-79`; `src/lib/components/hud-overlay.svelte:89-102`.
  Docs: `docs/features/captions-hud/flows.md:171-174`.

#### DT-13 Caption segmentation and focus

Status: partial.
Initial state: Raw text.
Transitions:

- Build [valid alignment] -> timed word mapping; invalid offsets including surrogate splits -> untimed segmentation.
- Merge -> coincident starts, group phrases by length and punctuation.
- Tick -> active index, completed extent and phrase; invalid/negative position -> no active word.
- New text -> rebuilds.
  Effects: Clock does not specify word projection.
  Reset and error: Invalid/negative position yields no active word; new text rebuilds.
  Code: `src-tauri/src/tts/captions.rs:83-113`; `src/lib/models/captions.ts:22-58`; `src/lib/models/captions.ts:61-149`; `src/lib/models/captions.ts:171-177`.
  Docs: `docs/features/captions-hud/states.md:101-119`.

#### DT-14 Caption glide

Status: undocumented.
Initial state: No painted target.
Transitions:

- Paint [first or animation off] -> settle.
- New target [drawn rectangle] -> tween from drawn position; same element -> reposition; null -> hold.
- Missing geometry -> settles instead; clear/release -> cancel or remove presentation.
  Effects: No visual retarget protocol in docs.
  Reset and error: Missing geometry settles; clear/release cancels or removes presentation.
  Code: `src/lib/utils/caption-glide.ts:39-103`; `src/lib/utils/caption-glide.ts:261-276`; `src/lib/utils/caption-glide.ts:34-34`; `src/lib/utils/caption-glide.ts:104-113`.
  Docs: `docs/features/captions-hud/states.md:101-119`.

#### DT-15 Duck worker epochs

Status: partial.
Initial state: Idle.
Transitions:

- Playback-started [effective config] -> Duck -> scan and lower eligible sessions; repeat -> updates config without restarting epoch.
- Poll -> includes late arrivals.
- Finish, config restore or timeout -> restore and idle.
- Unsupported backends -> no-op.
  Effects: Cmd explicit on both platforms, phase inferred; timeout known, repeated-start behavior absent.
  Reset and error: Lost finish relies on timeout poll; unsupported backends no-op.
  Code: `src-tauri/src/audio_duck.rs:100-103`; `src-tauri/src/audio_duck.rs:130-166`; `src-tauri/src/audio_duck.rs:300-377`; `src-tauri/src/audio_duck.rs:389-400`; `src-tauri/src/audio_duck.rs:521-574`; `src-tauri/src/commands/config.rs:58-66`.
  Docs: `docs/features/playback/README.md:44-46`; `docs/features/playback/README.md:159-160`.

#### DT-16 Volume restoration ownership

Status: partial.
Initial state: Empty or recovered journal.
Transitions:

- Eligible other session -> save original/applied and fade to scaled target.
- Windows -> uses session ID and individual fades; Linux -> excludes own and event streams, ramps together by index.
- Restore [live and difference ≤0.02] -> fade back; missing, unreadable or touched -> skip.
- Drain -> clears journal even on failed enumeration; crash leftovers -> retried at worker startup.
  Effects: Journal recovery runs at worker startup; skip cases are destructive; schema and recovery described, destructive skip cases missing.
  Reset and error: Missing/unreadable/touched skip; drain clears journal even on failed enumeration.
  Code: `src-tauri/src/audio_duck.rs:35-42`; `src-tauri/src/audio_duck.rs:250-311`; `src-tauri/src/audio_duck.rs:443-536`; `src-tauri/src/pulse.rs:133-154`.
  Docs: `docs/features/playback/data.md:78-93`; `docs/architecture/c4-containers.md:78-78`.
  Note: Secondary for the duck epoch (DT-15 canonical); DT-16 owns the journal and volume restore.

#### DT-17 Linux route watcher

Status: partial.
Initial state: Not watching.
Transitions:

- Start -> playback listener plus subscription worker.
- Reconcile [own stream off default] -> move to default.
- Server/sink/card and new input events -> trigger checks with settling; volume changes -> ignored.
- Missing data -> skip; subscription spawn failure or EOF -> retry after delay; thread creation failure -> leaves playback listener.
  Effects: Other platforms inert.
  Reset and error: Missing data skipped; spawn failure/EOF retries after delay; thread creation failure leaves playback listener.
  Code: `src-tauri/src/audio_route.rs:15-16`; `src-tauri/src/audio_route.rs:39-72`; `src-tauri/src/audio_route.rs:74-126`.
  Docs: `docs/features/playback/data.md:95-97` (pin repair covered, not degraded operation).

#### DT-18 Bluetooth reservation

Status: undocumented.
Initial state: Empty Linux ACTIVE.
Transitions:

- Reserve [default starts bluez_] -> replace ID and abort old task; false -> leaves prior slot.
- Play [valid WAV and matching unused ID] -> paplay task with piped input; stale/duplicate -> rejected.
- Invalid WAV -> returns before task; matching stop -> takes slot and aborts; completion -> invokes ID-scoped cleanup even on child error.
  Effects: Bluetooth sink example is not native transport documentation.
  Reset and error: Matching stop takes slot and aborts; completion cleans up even on child error.
  Code: `src-tauri/src/main.rs:255-261`; `src-tauri/src/bluetooth.rs:13-34`; `src-tauri/src/bluetooth.rs:35-92`.
  Docs: `docs/features/playback/data.md:95-97`.

#### DT-19 Bluetooth playback handoff

Status: undocumented.
Initial state: Element path.
Transitions:

- Play [Tauri Linux blob and context] -> provisional native owner -> reserve, decode rendered URL, trim offset, stretch speed, encode WAV.
- Dispatch synthetic play before completion; current success -> advances queue.
- Unavailable/preparation failure -> element; rejected play -> retry element then stop/report on failure.
- Superseded callbacks -> ignored.
  Effects: Caption position prefers native clock but activity still tests element readiness; no native clock or fallback branch in docs.
  Reset and error: Rejected play retries element then stops/reports; superseded callbacks ignored.
  Code: `src/lib/stores/playback-store.svelte.ts:811-829`; `src/lib/stores/playback-store.svelte.ts:1495-1570`; `src/lib/stores/playback-store.svelte.ts:1573-1601`.
  Docs: `docs/features/captions-hud/states.md:113-119`; `docs/features/playback/README.md:44-46`.
  Note: Secondary for the Bluetooth reservation slot (DT-18 canonical); DT-19 owns the rendered-audio handoff and element fallback.

### Browser and companion

#### BR-01 Worker native port

Status: partial.
Initial state: Disconnected.
Transitions:

- Connect [no port] -> opens native port, clears stale badge, sends hello [automatic].
- `onDisconnect` [same port] -> nulls port, drops trigger, releases with error badge [live route or not silent].
- Invalid native frame -> disconnects, nulls port, drops trigger, releases.
- Settings serialized -> permitted origins filter http(s) and allowed file, recomputes automatic, sends hello, connects if automatic else releases [no route].
- Install [no port, not automatic, no route] -> probes connect and releases after 1.5 s if still idle.
- Startup, installed, permission added/removed -> initialize.
  Effects: Settings gate, probe and badge heal are unstated in docs.
  Reset and error: Disconnect/invalid frame releases with badge; probe releases after 1.5 s idle.
  Code: `browser-extension/src/worker.ts:103-171`; `browser-extension/src/worker.ts:534-613`.
  Docs: `docs/features/browser-companion/states.md:17-38` (port machine omits settings gate, probe and badge heal).

#### BR-02 Worker capture route

Status: partial.
Initial state: Idle.
Transitions:

- Capture [increments invocation] -> stale generation exits.
- Existing reading -> posts stop before release.
- Release -> clears route, disconnects port [automatic off], clears timer.
- Scripts injected -> all-frame or target-document capture messages.
- Zero or multiple eligible frames -> badges and returns.
- Route -> installs timer for 15 s release with error badge.
- Start -> posts over connect; thrown path -> releases with error badge.
- Action, command, context menu, read-bubble and read-pdf entries -> feed capture; PDF continuation -> skips selection pass.
- Tab removed or loading -> stops reading and releases.
  Effects: Capture invocation increments generation; automatic-off controls port disconnect.
  Reset and error: Thrown path releases with error badge; 15 s timer releases with error badge.
  Code: `browser-extension/src/worker.ts:176-325`; `browser-extension/src/worker.ts:407-426`; `browser-extension/src/worker.ts:502-525`.
  Docs: `docs/features/browser-companion/flows.md:56-69` (docs flows give steps and timeout but not generation or release guards).

#### BR-03 Reply ordering owner

Status: partial.
Initial state: Fresh `ReadingOwner` [request id].
Transitions:

- Accepts only first matching accepted -> binds reading id.
- Matching rejected -> ended.
- State [matching reading id, strictly higher seq] -> advances seq and terminal `Status` ends it.
- Foreign, stale or post-ended frames -> rejected.
- `TriggerOwner` -> accepts only matching trigger_id states with higher seq, no accepted/rejected, terminal ends; newer trigger replaces owner.
  Effects: Explicit `Status` union and terminal helper, not an enum lifecycle; docs session table gives external phases, not owner ordering.
  Reset and error: Terminal Status ends; newer trigger replaces owner.
  Code: `browser-extension/src/protocol.ts:98-100`; `browser-extension/src/protocol.ts:212-266`.
  Docs: `docs/features/browser-companion/states.md:42-65`.

#### BR-04 Worker trigger announce and claim

Status: partial.
Initial state: No followed trigger.
Transitions:

- Announce [drops prior, notifies its claimers scoped disconnect] -> creates TriggerOwner, lists permitted origins, returns if automatic off or none.
- Permitted tabs -> receive trigger.
- Claim [live owner, matching trigger id, sender tab/frame/document] -> appends claim and replays latest state.
- Relay [owner.apply ordered] -> fans state to all claims; terminal -> clears trigger without scoped disconnect.
- Trigger control -> requires matching claimant and rejects seek.
  Effects: Scoped disconnect notified on announce replacement.
  Reset and error: Announce drops prior and notifies claimers; terminal clears without scoped disconnect.
  Code: `browser-extension/src/worker.ts:73-102`; `browser-extension/src/worker.ts:143-150`; `browser-extension/src/worker.ts:427-469`.
  Docs: `docs/features/browser-companion/flows.md:114-124` (flow covers announce and claim, not late-claim catch-up or scoped drop).

#### BR-05 Content reading follow

Status: partial.
Initial state: Capture message.
Transitions:

- Unsupported highlight API or unfocused editable frame -> replies null; changed selection on reader -> first capture errors; empty selection -> replies empty/pdf flag.
- Epoch increments; stale PDF parse -> replies null; page-reader errors -> reply error; over-cap -> replies error.
- Begin -> stops prior reading, cleans, anchors, stores reading owner, responds text and token.
- Accepted [owner.apply] -> presents box or stops and cleans invalid anchor; state -> shows word or cleanup on terminal; completed PDF with more and open overlay -> sends read-pdf next; rejected -> cleans; invalid anchor during state -> sends stop and cleans.
- Trigger message [valid event, selection match] -> cleans locally, anchors TriggerOwner, presents, claims else cleans.
- Scoped disconnect -> clears only matching owner or trigger; pagehide -> stops and cleans.
  Effects: Docs states describe highlight rules and chunk handover, not capture guards.
  Reset and error: Rejected/invalid anchor cleans; pagehide and scoped disconnect clear.
  Code: `browser-extension/src/content.ts:251-267`; `browser-extension/src/content.ts:367-464`; `browser-extension/src/content.ts:521-672`; `browser-extension/src/content.ts:732-735`.
  Docs: `docs/features/browser-companion/states.md:67-82`.

#### BR-06 Page caption paint and glide

Status: undocumented.
Initial state: Unpainted.
Transitions:

- Present -> creates glide with animation setting; show -> updates status dot, label and pause glyph.
- Wordless frame, missing glide/anchor, unmappable range or unchanged key -> holds last paint instead of teardown; new key -> follows scroll then paints.
- Glide paint [same key] -> repositions; [not animating, no prior mark/rect] -> settles instantly; else -> starts tween from prior rect, same-line travel or cross-line width-only morph.
- Disconnected range -> cancels tween; release -> cancels tween, removes mark and clears painted state; empty client rects -> remove the mark but still record the range as painted.
  Effects: Reduced motion disables gliding; docs only say highlight follows state frames.
  Reset and error: Release removes mark and painted state; empty rects remove only the mark; disconnected range cancels tween.
  Code: `browser-extension/src/content.ts:466-499`; `browser-extension/src/glide.ts:30-80`; `browser-extension/src/glide.ts:121-158`; `browser-extension/src/glide.ts:171-249`; `browser-extension/src/glide.ts:86-108`; `browser-extension/src/content.ts:374-374`.
  Docs: `docs/features/browser-companion/states.md:69-71`.

#### BR-07 Follow scroll

Status: undocumented.
Initial state: Idle.
Transitions:

- Present -> starts following anchor root, records nearest scrolling ancestor or window.
- Wheel, touch and navigation keys -> pause follow for 5 s; box scroll -> repositions mark.
- Follow word [not paused, 400 ms since last, nonzero rect, outside 0.15–0.82 band] -> scrolls port or window to 0.34 band, smooth unless reduced motion.
- Cleanup -> removes listeners and zeroes pause and last-follow marks.
  Effects: Docs frame follow lacks scroll ownership.
  Reset and error: Cleanup removes listeners and marks.
  Code: `browser-extension/src/content.ts:177-250`; `browser-extension/src/content.ts:374-377`.
  Docs: `docs/features/browser-companion/states.md:69-71`.

#### BR-08 Selection bubble

Status: undocumented.
Initial state: Disabled.
Transitions:

- Enabled -> installs selection, pointer, key, scroll, resize and pagehide listeners.
- Refresh [enabled, not dragging, non-collapsed nonblank noneditable selection with nonzero rect] -> creates or reuses pill clamped above selection else below.
- Pointerdown outside -> hides and starts drag; pointerup or cancel -> clears drag and refreshes; Escape -> hides.
- Disable -> removes listeners, clears drag and hides.
- Site access and stored setting -> gate enable; storage change -> reloads; dead extension context on click -> nothing sent; send failure -> `cleanup`.
  Effects: Docs only note bubble starts on for allowed sites.
  Reset and error: Disable removes listeners and hides; Escape hides.
  Code: `browser-extension/src/selection-bubble.ts:12-135`; `browser-extension/src/content.ts:59-90`.
  Docs: `docs/features/browser-companion/flows.md:31-31`.

#### BR-09 PDF reader view and chunk handover

Status: partial.
Initial state: Idle.
Transitions:

- Reader capture -> opens overlay: file tab requests bytes through worker, other tabs fetch URL; invalid PDF -> destroy task and throw; first-open failure -> closes overlay; start page from hash clamped; overlay field -> shows start page.
- Next false same start page -> resets cursor; different page -> clears article and restarts at page.
- Next true with closed reader -> errors; else cursor moves to chunk end; batches extracted until block exists or pages end.
- Empty first open from page 1 -> closes; other empty -> keeps overlay and errors; missing cursor -> errors no more text; over-cap lone block -> errors; range plus more -> returned.
- Close -> removes overlay and destroys document; hook -> queues calls.
- Content-side epoch -> drops newer parse; over-cap reply -> errors; completed chunk with more and overlay present -> asks next chunk; closing overlay -> leaves page text and anchor observer stops reading.
  Effects: Docs reader table and flow cover phases, not cursor reset or first-open cleanup rules.
  Reset and error: Errors as above; invalid PDF throws; close destroys document.
  Code: `browser-extension/src/pdf.ts:178-185`; `browser-extension/src/pdf.ts:253-341`; `browser-extension/src/content.ts:500-520`; `browser-extension/src/content.ts:556-581`; `browser-extension/src/content.ts:655-663`.
  Docs: `docs/features/browser-companion/states.md:73-82`; `docs/features/browser-companion/flows.md:80-107`.

#### BR-10 Page relay

Status: undocumented.
Initial state: Same-window same-origin page message.
Transitions:

- Ping [relay marker, valid id] -> replies success only when site allowed.
- Request -> requires site allowed and live extension context, posts relay to worker.
- Worker -> refuses missing tab or URL, checks has-site-access, validates GET/POST allowlist and body byte cap, forwards loopback control, returns reply.
- First pending relay -> starts 20 s keepalive tick; last -> clears it.
- Invalid or disallowed page message -> ignored without a reply; worker refusal or transport failure -> error response.
  Effects: Docs reviewed baseline omits the page-to-worker relay and its pending counter.
  Reset and error: Worker refusals and transport errors return error responses; last pending clears keepalive.
  Code: `browser-extension/src/content.ts:673-731`; `browser-extension/src/relay.ts:60-147`; `browser-extension/src/worker.ts:326-368`.
  Docs: none in reviewed baseline.

#### BR-11 Native host relay

Status: undocumented.
Initial state: Start.
Transitions:

- Endpoint from env or platform default; open channel [Windows pipe busy retries five times at 1 s] else write error frame and exit.
- Success -> takes second handle, spawns stdin and desktop threads.
- Stdin frame [client parse fails] -> sends browser error and ends thread; pipe write failure -> sends error; stdin EOF or read error -> sends browser closed.
- Desktop frame -> forwarded; desktop EOF or read error -> sends closed with reason.
- Main loop -> writes frames to stdout, terminal error frame then exit; stdout failure -> exits; frame length bounded.
  Effects: Docs transport and error flow describe endpoint and exits, not thread ownership or retry.
  Reset and error: Error/closed frames and exits as above.
  Code: `browser-native-host/src/main.rs:237-270`; `browser-native-host/src/main.rs:305-437`; `browser-native-host/src/lib.rs:5-43`.
  Docs: `docs/features/browser-companion/data.md:19-28`; `docs/features/browser-companion/data.md:53-53`; `docs/features/browser-companion/flows.md:136-137`.

#### BR-12 Bridge client registry

Status: undocumented.
Initial state: Empty registry.
Transitions:

- Connection accepted -> client registered with automatic false.
- Windows accept loop -> recreates next pipe before serving [creation failure logs and breaks loop]; connect failure -> logs and skips serve.
- Unix -> removes stale socket, binds listener and serves each stream.
- Hello -> sets per-client automatic and latches handshake seen, emits status.
- Status -> reports connected for any client and automatic for any true.
- Disconnect -> clears automatic, removes client and emits status.
  Effects: Explicit trigger source enum belongs to session announce path, not registry.
  Reset and error: Creation failure breaks accept loop; connect failure skips serve.
  Code: `src-tauri/src/browser_bridge.rs:345-410`; `src-tauri/src/browser_bridge.rs:444-474`; `src-tauri/src/browser_bridge.rs:522-552`; `src-tauri/src/browser_bridge.rs:830-840`; `src-tauri/src/browser_bridge.rs:882-908`; `src-tauri/src/browser_bridge.rs:84-88`.
  Docs: `docs/features/browser-companion/data.md:59-65` (clients and status aggregation without accept or hello transitions).

#### BR-13 Bridge session lifecycle

Status: partial.
Initial state: No session.
Transitions:

- Start [valid text] -> sanitizes and paginates, builds reading session keyed browser-request id.
- Install -> finishes all prior sessions cancelled then inserts; accepted send failure -> finishes cancelled.
- Ticker -> starts before async speak_queued; speak failure -> finishes error only when no audio delivered.
- Finished command -> maps completed/error/other to cancelled.
- Finish [first cancelled swap] -> stores terminal status, emits inactive, sends terminal state and removes.
- Stop control -> aborts synthesis and finishes cancelled.
- Trigger begin -> validates raw and spoken text, installs trigger session, failed announce removes; fail_trigger -> finishes error if present.
  Effects: Explicit internal `SessionStatus` enum; docs session table omits replacement, delivered gate and idempotence.
  Reset and error: Failed send/finish/stop paths as above; first cancelled swap is idempotent.
  Code: `src-tauri/src/browser_bridge.rs:133-175`; `src-tauri/src/browser_bridge.rs:1032-1159`; `src-tauri/src/browser_bridge.rs:1284-1290`; `src-tauri/src/browser_bridge.rs:1333-1373`; `src-tauri/src/browser_bridge.rs:1006-1017`.
  Docs: `docs/features/browser-companion/states.md:40-65`.

#### BR-14 Bridge caption tiles and state projection

Status: partial.
Initial state: No session.
Transitions:

- Audio fragment and stream events -> ignored.
- Live first session -> receives delivered flag and caption event; trigger session -> discovers sequential tiles by find-in-spoken-text after prior end, unmatched tile unplaced and degrades.
- Event text mismatch -> ignored; captions rebase edge whitespace and same-length punctuation; validation failure -> degrades fragment.
- Audible event [trigger sessions] -> sets active fragment only when tile text matches else sentinel.
- Ticker every 50 ms -> exits cancelled, projects changed status, word and reason with monotonic seq, exits on send failure or terminal status.
- Word -> projected only playing/paused with valid captions, maps word timing through tile and source map, widens attached punctuation.
- Progress command -> ignores trigger frames not matching active fragment, stores position and fragment, transitions playing/buffering to paused and buffering/paused to playing.
  Effects: Docs session table mentions ticker; fields omit tile discovery and guards.
  Reset and error: Ticker exits on cancelled/send failure/terminal status; validation failure degrades fragment.
  Code: `src-tauri/src/browser_bridge.rs:560-760`; `src-tauri/src/browser_bridge.rs:1292-1331`; `src-tauri/src/browser_bridge.rs:1377-1481`.
  Docs: `docs/features/browser-companion/states.md:47-65`.

#### BR-15 Trigger announce wait

Status: partial.
Initial state: Valid trigger.
Transitions:

- [raw nonblank within text cap, spoken nonblank] -> installs trigger session and spawns announce thread.
- Thread polls up to 2 s every 25 ms for any automatic client; cancelled -> short-circuits.
- Timeout or cancellation -> swaps cancelled and removes session if first.
- Ready -> snapshots automatic followers into recipients.
- Trigger-started delivery failure -> cancels and removes; success -> starts ticker.
  Effects: Docs flow states wait and cancel, not poll, cancellation ownership or recipient snapshot.
  Reset and error: Timeout/cancel/delivery failure cancels and removes.
  Code: `src-tauri/src/browser_bridge.rs:1172-1268`; `src-tauri/src/browser_bridge.rs:1284-1290`.
  Docs: `docs/features/browser-companion/flows.md:114-124`.

#### BR-16 Click-to-seek resolution

Status: partial.
Initial state: Reading only.
Transitions:

- Worker -> rejects trigger seek.
- Content plain unmodified left click [reader full capture with seek capability, live owner and valid anchor, no panel hit, collapsed selection, caret inside captured parts] -> prevents default and sends offset.
- Worker -> validates nonnegative safe integer up to 65536 and sender frame/document/token/reading identity.
- Bridge control -> requires live uncancelled session and matching recipient; missing offset -> logs; only reading kind.
- Resolve [offset inside raw text] -> maps to spoken offset, picks last placed nonempty tile reaching it else clamps to last, uses captioned word start or tile start.
- Requests seek fill and emits playback-seek-to.
- Store -> requires current session, processing queue and no stream scheduler, seeks current fragment or queue, parks missing target until matching fragment arrives.
  Effects: Docs flow covers path, not bounds or pending target.
  Reset and error: Missing offset logs; invalid identity rejected; parked target belongs to PB-10.
  Code: `browser-extension/src/content.ts:122-167`; `browser-extension/src/worker.ts:480-494`; `src-tauri/src/browser_bridge.rs:967-1005`; `src-tauri/src/browser_bridge.rs:1489-1534`; `src/lib/stores/playback-store.svelte.ts:1771-1800`; `src/lib/stores/playback-store.svelte.ts:1221-1228`.
  Docs: `docs/features/browser-companion/flows.md:71-78`.
  Note: Secondary for the deferred store target; PB-10 is canonical.

#### BR-17 Browser audio follow binding

Status: partial.
Initial state: No followed audio.
Transitions:

- Fragment activation -> binds session id from fragment and clears pending seek on session mismatch.
- Stream caption announcement -> binds session when announced stream identity changes and emits audible fragment.
- Progress reports -> only non-null session with no pending fragment load.
- Finish reports -> completed/error/cancelled and clears; streamed, batch error and stop paths -> call finish.
- Bridge inactive browser-reading [matching current session] -> clears binding and marks queue terminal, other session ignored.
  Effects: Docs flow describes states and finish, not which clip owns binding or inactive race.
  Reset and error: Inactive matching session clears; finish clears; other session ignored.
  Code: `src/lib/stores/playback-store.svelte.ts:535-545`; `src/lib/stores/playback-store.svelte.ts:576-583`; `src/lib/stores/playback-store.svelte.ts:784-794`; `src/lib/stores/playback-store.svelte.ts:846-858`; `src/lib/stores/playback-store.svelte.ts:1270-1273`; `src/lib/stores/playback-store.svelte.ts:1357-1363`; `src/lib/stores/playback-store.svelte.ts:2020-2029`.
  Docs: `docs/features/browser-companion/flows.md:56-68`.
  Note: Secondary for pending-seek clearing (PB-10 canonical); BR-17 owns audio-session binding.

#### BR-18 Double-copy trigger handoff

Status: partial.
Initial state: Speak-request with trigger pending (emitted by IN-02) or page copy event.
Transitions:

- Page copy event -> wakes worker.
- Layout -> invokes speak_queued preserving trigger.
- Synthesis -> allocates trigger id, captures pre-sanitize raw text, calls begin_trigger after post-processing unless file output enabled with nonempty directory; command error -> calls fail_trigger.
- speak_now -> tags hotkey the same way.
  Effects: Explicit `TriggerSource` enum on Rust side and `TriggerSource` union in the extension; docs trigger states own pair memory, browser flows own announce.
  Reset and error: Command error calls fail_trigger; docs split ownership.
  Code: `src-tauri/src/browser_bridge.rs:84-89`; `browser-extension/src/protocol.ts:1-3`; `src-tauri/src/clipboard/mod.rs:195-220`; `src/routes/layout-startup.ts:55-68`; `src-tauri/src/commands/tts/synthesis.rs:1161-1178`; `src-tauri/src/commands/tts/synthesis.rs:1377-1381`; `src-tauri/src/commands/tts/synthesis.rs:1499-1504`; `src-tauri/src/commands/tts/synthesis.rs:2262-2277`; `src-tauri/src/commands/tts/synthesis.rs:2373-2378`; `browser-extension/src/content.ts:105-108`; `browser-extension/src/worker.ts:369-377`.
  Docs: `docs/features/trigger/states.md:32-57`; `docs/features/browser-companion/flows.md:114-124`.
  Note: Secondary for matched-pair -> speak-request emission (IN-02 is canonical); BR-18 owns the bridge-side trigger session.

#### BR-19 Companion registration and staging

Status: undocumented.
Initial state: Startup.
Transitions:

- `ensure registrations`.
- Staging -> recursively copies changed bundled or dev companion files; missing bundle -> returns destination; debug build -> stops after staging; missing bundled host -> skips.
- Platform register -> writes manifest only when changed and points per-browser registry on Windows [detected Chromium keys or default Chrome, separate Firefox manifest and key]; Linux -> copies transient AppImage host with executable mode then writes manifests for detected browsers; macOS -> writes Chromium manifests despite flow claiming no step.
- Manifest path -> strips extended-length prefix.
  Effects: Docs describe generated manifests and install script, not idempotent write or host lookup branches.
  Reset and error: Missing bundle/host skip; debug stops after staging.
  Code: `src-tauri/src/browser_registration.rs:96-165`; `src-tauri/src/browser_registration.rs:369-419`; `src-tauri/src/browser_registration.rs:507-532`; `src-tauri/src/browser_registration.rs:636-694`; `src-tauri/src/main.rs:105-114`; `src-tauri/src/browser_registration.rs:54-72`.
  Docs: `docs/features/browser-companion/data.md:103-114`; `docs/features/browser-companion/flows.md:25-25`.

#### BR-20 Extension options settings

Status: undocumented.
Initial state: Options mount.
Transitions:

- Refresh -> reads four default-on settings and origin list, toggles access highlight.
- Save -> writes storage; enabling site-bound setting with no sites requests all-site permission in gesture before apply; un-granted saves still store setting then throw.
- Site grant -> requires permission within gesture else changes nothing; remove origin -> then apply.
- Site form -> validates http(s) and rejects credentials.
- Apply -> posts settings to worker and throws on error; storage or permission changes -> refresh.
- Worker settings message only from options URL -> initializes automatic, content-script registration or unregistration and tab refresh; content script -> reloads panel, animation and bubble settings.
  Effects: Docs list stored keys and first-run prompt only.
  Reset and error: Un-granted save throws after storing; apply throws on error.
  Code: `browser-extension/src/options.ts:13-118`; `browser-extension/src/worker.ts:400-405`; `browser-extension/src/worker.ts:538-587`; `browser-extension/src/content.ts:63-90`.
  Docs: `docs/features/browser-companion/data.md:92-101`; `docs/features/browser-companion/flows.md:27-31`.

### History and cache

#### HS-01 Saved-audio lookup cascade

Status: partial.
Initial state: No candidate.
Transitions:

- History gate on -> scans newest successful entries matching text, engine and voice [output file exists]; unreadable file -> logs and yields no history result without trying older entries.
- Fallback -> hashed speech cache.
- Miss -> paginate; fewer than two fragments -> none; every fragment must hit -> concatenated audio, first cache-sourced fragment sets source.
- Join failure -> logs and returns none; caller -> synthesizes on none.
  Effects: Explicit `CachedSource` enum (`History`, `SpeechCache`); file-output branch runs before replay return.
  Reset and error: Unreadable match short-circuits; join failure returns none; caller synthesizes.
  Code: `src-tauri/src/commands/tts/synthesis.rs:975-1046`; `src-tauri/src/commands/tts/synthesis.rs:1051-1086`; `src-tauri/src/commands/tts/synthesis.rs:1113-1127`; `src-tauri/src/commands/tts/synthesis.rs:1514-1536`.
  Docs: `docs/features/history-cache/flows.md:101-110` (order and fragment join named, not unreadable-match short circuit or mixed-source flag).

#### HS-02 Speech cache write and budget eviction

Status: partial.
Initial state: Absent.
Transitions:

- Save [fresh audio] -> hashes engine, voice, text into 16-hex `.audio`; directory or write failure -> warns and returns before eviction; caption sidecar absent -> removes stale sidecar, sidecar write failure -> warns and eviction still runs.
- Evict [after every successful write] -> reads `.audio` files, sums audio plus sidecar bytes, pops the newest entry unconditionally, removes oldest files until total fits; removal failure -> warns and continues; unreadable metadata entries -> skipped.
- Read [any hit] -> returns bytes with optional captions, touches no file time.
  Effects: Newest entry is popped unconditionally before budget trimming; read touches no file time.
  Reset and error: Write failure stops before eviction; removal failure warns; docs describe budget, newest retention and write-failure stop, not newest pop-before-budget or per-file failure handling.
  Code: `src-tauri/src/commands/tts/synthesis.rs:887-950`; `src-tauri/src/commands/tts/synthesis.rs:952-964`.
  Docs: `docs/features/history-cache/states.md:61-65`; `docs/features/history-cache/data.md:118-120`.

#### HS-03 History audio filename allocation

Status: partial.
Initial state: Minute counter starts empty, zero.
Transitions:

- Save [history config enabled only] -> resolves temp or persistent folder, ignores directory-create error, computes local minute key, increments counter before the write.
- Count one -> unsuffixed name; later counts -> append `-N`.
- Write success -> returns path; failure -> logs and returns none while the consumed suffix is not released.
  Effects: Storage choice is explicit `StorageMode` enum and retention `AutoDeleteMode` enum, neither modelled here; caller already checked effective gate.
  Reset and error: Directory-create error ignored; write failure leaves consumed suffix unreleased.
  Code: `src-tauri/src/config/mod.rs:56-64`; `src-tauri/src/history.rs:955-1011`.
  Docs: `docs/features/history-cache/data.md:108-116`; `docs/features/history-cache/states.md:38-41` (counter consumption on failure not described).

#### HS-04 Queued fragment batch persistence

Status: partial.
Initial state: No saved iterator.
Transitions:

- Split reading [total > 1] -> assigns `batch_<ms>`.
- Per-fragment lookup must hit for every fragment; any miss -> leaves saved none and every fragment fresh.
- Stop flag [before fragment] -> clears queue, emits `pagination:stopped` and returns; JIT cancel or abort after synthesis -> returns before save.
- Fresh fragment -> writes cache then history [gate on, not replay], emits `history-updated` per fragment.
- Replay -> skips cache, history and telemetry; fragment index/total metadata -> only on splits.
  Effects: Replaying flag is all-or-nothing, not per fragment.
  Reset and error: Any miss leaves all fresh; stop/abort before save leaves no saved iterator.
  Code: `src-tauri/src/commands/tts/synthesis.rs:2438-2469`; `src-tauri/src/commands/tts/synthesis.rs:2479-2492`; `src-tauri/src/commands/tts/synthesis.rs:2613-2615`; `src-tauri/src/commands/tts/synthesis.rs:2661-2701`.
  Docs: `docs/features/history-cache/states.md:82-89`; `docs/features/history-cache/flows.md:54-66` (cover queue order and partial batches, not all-or-nothing reuse or per-fragment refresh event).

#### HS-05 Cleanup scheduler and retention gate

Status: partial.
Initial state: First run immediate, later cycles sleep 24 h.
Transitions:

- Each cycle -> rereads effective gate, orphan flag and auto-delete; gate off -> skips all deletion and keeps pacing.
- Orphan flag on -> orphan cleanup then retention; off -> retention only; each error -> logs and counts zero.
- Manual command -> refuses gate off; drops config lock, runs orphan scan only if flagged, then retention; inner errors -> log zero and still return counts.
  Effects: Explicit `AutoDeleteMode` branches `Never`, `KeepLatest` and `AfterDays`; neither path emits `history-updated` after pruning.
  Reset and error: Errors log and count zero; manual command refuses gate off; docs omit manual refusal, swallowed errors and missing list refresh.
  Code: `src-tauri/src/history.rs:888-949`; `src-tauri/src/history.rs:774-856`; `src-tauri/src/commands/history.rs:466-516`.
  Docs: `docs/features/history-cache/states.md:69-78`; `docs/features/history-cache/flows.md:169-181`.

#### HS-06 Rename reading and batch title propagation

Status: partial.
Initial state: Title starts from first entry metadata.
Transitions:

- Submit [trimmed length at most 200, entry exists] -> clones the log, writes or removes `title` on the target and every entry sharing its batch_id, bumps last_modified, saves then swaps memory.
- Save failure -> returns error before memory swap; empty title -> removes the key.
- Dialog opens from row menu with current title, refuses close while busy, closes only on success; success -> mirrors title onto every local item of the reading.
  Effects: Batch title propagation and save-before-swap.
  Reset and error: Save failure returns before swap; dialog refuses close while busy; docs E3 states only entry exists and title set, not batch propagation, length limit, save-before-swap or dialog retention.
  Code: `src-tauri/src/commands/history.rs:56-86`; `src/lib/components/recent-history.svelte:169-184`; `src/lib/components/recent-history.svelte:411-435`.
  Docs: `docs/features/history-cache/states.md:42-42`.

#### HS-07 Clear-all history (latent)

Status: undocumented; latent.
Initial state: Local list loaded.
Transitions:

- clearAll [Tauri invoke available] -> invokes clear_history.
- Backend -> locks, clears entries and tracking maps, counters and last_modified, deletes no audio file and emits no event, then saves.
- Save failure -> returns error after memory clear.
- Store -> clears items, events and statistics only on success, wraps failure.
  Effects: Command registered and exposed; no caller found in src beyond the dead store method.
  Reset and error: Save failure errors after memory clear; store clears only on success.
  Code: `src/lib/stores/history-store.svelte.ts:217-235`; `src-tauri/src/commands/history.rs:97-107`; `src-tauri/src/history.rs:232-242`; `src-tauri/src/main.rs:294-294`.
  Docs: `docs/features/history-cache/data.md:159-163`.

#### HS-08 History list paging and search (latent)

Status: undocumented; latent.
Initial state: `list_history` and `search_history` registered, no frontend invoke found.
Transitions:

- `list_history` [optional options] -> defaults newest order, limit 100, offset 0; oldest -> reverses stored order, then skip and take.
- `search_history` [options] -> parses start and end dates, filters text, engine, voice, success and range, defaults limit 100 and offset 0; no sort.
- Store filter and sort setters plus model filter, sort, paginate and query helpers -> no UI caller; recent-history owns local search and filters and slices by visible limit.
- HistoryManager paginated getter -> also unreferenced.
  Effects: Latent.
  Reset and error: Not applicable; no UI caller found.
  Code: `src-tauri/src/commands/history.rs:317-417`; `src/lib/stores/history-store.svelte.ts:240-287`; `src/lib/models/history.ts:273-321`; `src-tauri/src/main.rs:316-317`.
  Docs: `docs/features/history-cache/data.md:159-163`.

#### HS-09 Store load and refresh

Status: partial.
Initial state: Empty defaults (temp storage, keep 50).
Transitions:

- loadHistory: initInvoke outside Tauri or import failure -> items and events empty, error set, loading false.
- Otherwise -> loading true, error null, invoke get_history; success -> maps entries, recomputes statistics, stamps last_updated; failure -> sets error and empties items; finally -> loading false.
- refresh -> aliases load; addItem -> prepends; updateItem -> merges and recomputes.
- No request generation guard; each completion -> replaces state.
- History page -> loads only when items empty; Play page -> loads when gate effective and empty.
  Effects: Docs name event-driven full fetch and per-webview list, not loading, error or empty-guard behavior.
  Reset and error: Failure sets error and empties items; finally clears loading.
  Code: `src/lib/stores/history-store.svelte.ts:92-146`; `src/lib/stores/history-store.svelte.ts:151-167`; `src/lib/components/history-page.svelte:8-12`; `src/lib/components/play-page.svelte:382-383`.
  Docs: `docs/features/history-cache/data.md:135-141`; `docs/features/history-cache/flows.md:47-49`.
  Note: Primary for store load state; HS-11 maps here.

#### HS-10 Optimistic list mutation

Status: undocumented.
Initial state: Loaded list.
Transitions:

- updateItem [id found] -> merges fields, recomputes statistics, stamps time; absent id -> ignored.
- deleteItem -> invokes then filters only on success.
- deleteItems -> invokes each sequentially, accumulates errors, throws before any local filter when one fails so successful backend deletions stay visible.
- deleteBatch -> filters by batch on success; clearAll -> also clears events; rename -> mirrors metadata on every item of that reading.
  Effects: None emit or reload; external history-updated refresh owns later replacement.
  Reset and error: Partial failure throws before any local filter; docs describe memory-only UI list and backend deletes, not local mutation or partial-failure policy.
  Code: `src/lib/stores/history-store.svelte.ts:151-235`; `src/lib/stores/history-store.svelte.ts:384-398`; `src/lib/components/recent-history.svelte:159-163`; `src/lib/components/recent-history.svelte:177-179`; `src/lib/utils/history-events.ts:38-40`.
  Docs: `docs/features/history-cache/data.md:135-141`; `docs/features/history-cache/data.md:131-134`.

#### HS-11 History event listener lifecycle and gate cache

Status: undocumented.
Initial state: listeners null, historySaves null.
Transitions:

- Start outside Tauri -> returns.
- Otherwise -> one shared promise registers history-updated -> refresh, speak-request -> skip only when gate cached false else 100 ms timeout refresh, config-changed -> reread gate.
- Import or listen error -> logs and caches whatever registered.
- After await, gate read -> fires unawaited; read failure -> stores null and logs.
- Stop -> takes pending promise, nulls field before await, unlistens; restart -> registers anew; stop -> leaves gate cache.
  Effects: Docs list events and refresh, not registration, failure or gate caching.
  Reset and error: Read failure stores null and logs; stop leaves gate cache.
  Code: `src/lib/utils/history-events.ts:12-72`; `src/routes/layout-startup.ts:51-51`; `src/routes/layout-startup.ts:84-84`.
  Docs: `docs/features/history-cache/data.md:122-133`.
  Note: Secondary for refresh triggering; HS-09 is canonical for load state.

#### HS-12 History route gate

Status: partial.
Initial state: historyAllowed null.
Transitions:

- Mount [non-Tauri] -> false and redirect home; [Tauri] get_config.
- Success -> effective gate; failure -> false.
- False -> redirects and renders inactive notice with settings link; true -> renders page; null -> blank.
  Effects: Implicit tri-state null, true, false.
  Reset and error: Config failure treated as false; docs state gate off effect and inferred UI hiding, route loading, config failure and redirect not described.
  Code: `src/routes/history/+page.svelte:10-49`.
  Docs: `docs/features/history-cache/states.md:69-78`.

#### HS-13 Reading-row action lock

Status: undocumented.
Initial state: Idle `actionInProgress` null.
Transitions:

- Row action -> runAction sets reading id, clears actionError and message.
- Success -> sets message and calls onSuccess; throw -> sets string error and onError; finally -> clears id.
- busy derived from non-null -> disables select-all, row checkboxes, delete-selected, restore click, play button, menu trigger and rename dialog submit; row checkbox and restore also require not playbackBusy.
  Effects: One action at a time across readings; docs omit the UI lock and its error routing.
  Reset and error: Finally clears id; throw routes error and onError.
  Code: `src/lib/components/recent-history.svelte:110-126`; `src/lib/components/recent-history.svelte:240-265`; `src/lib/components/recent-history.svelte:289-305`; `src/lib/components/recent-history.svelte:340-362`; `src/lib/components/recent-history.svelte:430-434`.
  Docs: `docs/features/history-cache/flows.md:150-167`.

#### HS-14 Bulk selection and delete confirmation

Status: undocumented.
Initial state: Selection empty.
Transitions:

- readings -> derive from grouped, filtered, limit-sliced rows.
- Checkbox -> toggles id; select-all -> replaces with visible ids or clears; indeterminate -> when some visible selected.
- selectedReadings -> intersects selection with visible rows; hidden selected ids -> persist across filter changes, while select-all replaces them with the visible ids; delete-selected -> opens visible selected list, row delete -> opens one.
- Dialog -> open while list nonempty; close -> clears list.
- Confirm -> copies list, clears it immediately, returns if empty; runAction -> refuses when playbackBusy; loop -> deletes batch or entry per reading, dropping each id from selection after success; mid-loop failure -> stops remaining with error while dialog already closed.
  Effects: Docs cover backend deletes and stop-before-delete, not selection or confirmation state.
  Reset and error: Mid-loop failure stops with error after dialog closed.
  Code: `src/lib/components/recent-history.svelte:106-116`; `src/lib/components/recent-history.svelte:151-167`; `src/lib/components/recent-history.svelte:240-265`; `src/lib/components/recent-history.svelte:437-459`; `src/lib/components/recent-history.svelte:85-105`; `src/lib/components/recent-history.svelte:120-126`; `src/lib/components/recent-history.svelte:295-298`; `src/lib/components/recent-history.svelte:392-392`.
  Docs: `docs/features/history-cache/flows.md:150-184`.

#### HS-15 Replay claim and row stop toggle

Status: partial.
Initial state: historyReadingId null.
Transitions:

- Row play [not busy] -> store sets `entry:` or `batch:` id before invoke; invoke error -> clears id and throws; batch path -> identical.
- Row button [id matches and playback busy] -> shows stop; click -> stops local playback and invokes stop_speaking, then returns if it was current, otherwise proceeds to play target after stop.
- Button -> disabled while any action, while synthesizing or without audio; spinner -> while action or current reading loading.
- Playback store -> clears id on replay and on new synthesis.
  Effects: Ownership and terminal attribution belong to PB-04/PB-13.
  Reset and error: Invoke error clears id and throws; docs cover replay flow and unscoped claim, not claim-before-IPC, error reset or stop-then-play toggle.
  Code: `src/lib/components/recent-history.svelte:138-149`; `src/lib/components/recent-history.svelte:340-354`; `src/lib/stores/history-store.svelte.ts:292-312`; `src/lib/stores/history-store.svelte.ts:366-379`; `src/lib/stores/playback-store.svelte.ts:1603-1605`; `src/lib/stores/playback-store.svelte.ts:2116-2119`.
  Docs: `docs/features/history-cache/flows.md:127-148`.
  Note: Secondary for restore (PB-04) and terminal attribution (PB-13); HS-15 owns the history-row claim and stop-toggle.

#### HS-16 Batch replay missing fragments

Status: partial.
Initial state: Not playing.
Transitions:

- Busy player -> refuse; empty batch -> error.
- Otherwise -> sort by fragment_index, show HUD with joined text and total duration, emit `pagination:started`.
- Per entry -> skip absent output_path, missing file or read error into missing list; each emitted fragment -> claims unscoped playback, carries is_final by original index.
- After loop -> emits `batch:warning` only when missing list nonempty; no `pagination:complete`; missing tail -> leaves final marker unsent.
  Effects: Busy guard reads the Rust player, whose production sender reachability is PB-22.
  Reset and error: Empty batch errors; missing tail leaves final marker unsent; docs cover sorting, refusal and warning, not event or terminal-marker gap.
  Code: `src-tauri/src/commands/history.rs:607-760`.
  Docs: `docs/features/history-cache/states.md:88-89`; `docs/features/history-cache/flows.md:141-148`.
  Note: Secondary for player busy-state reachability (PB-22 canonical).

#### HS-17 Playing-entry delete fence (latent)

Status: partial; latent.
Initial state: No playing-entry id recorded.
Transitions:

- Delete [player.get_playing_entry_id equals entry id] -> refused.
- Only None writers found: `stop_all_audio`, `abort`; no Some setter exists in src, so no path found in the searched source makes the fence match.
- Batch delete -> has no such check.
  Effects: Docs E4 and delete flow assert the playing guard.
  Reset and error: Not reachable; latent.
  Code: `src-tauri/src/commands/history.rs:250-259`; `src-tauri/src/audio/player.rs:541-550`; `src-tauri/src/commands/playback.rs:72-77`; `src-tauri/src/abort.rs:112-120`.
  Docs: `docs/features/history-cache/states.md:43-43`.
  Note: Secondary for player entry identity; PB-22 is canonical.

### External control

#### CT-01 Control server bind and accept

Status: partial.
Initial state: Unstarted.
Transitions:

- `start` [environment address or default `127.0.0.1:43117`, loopback or `localhost` only] -> accept thread.
- [bind ok] -> Listening with per-connection threads sharing a wait lock.
- [non-loopback or bind error] -> log and Not running, no retry.
- Accept error -> logs and loop continues; dropping listener -> ends server.
  Effects: Registration lock poisoning is recovered with `into_inner`; docs name Listening/Not running but omit address precedence, accept-error continuation and wait-lock lifetime.
  Reset and error: Non-loopback/bind error logs and leaves Not running without retry.
  Code: `src-tauri/src/control_server.rs:22-23`; `src-tauri/src/control_server.rs:100-138`; `src-tauri/src/control_server.rs:894-907`.
  Docs: `docs/features/external-control/states.md:44-47`; `docs/features/external-control/data.md:17-25`; `docs/features/external-control/flows.md:19-24`.

#### CT-02 HTTP connection and request admission

Status: partial.
Initial state: Connection.
Transitions:

- [5 s read/write timeouts] -> read loop.
- Read loop [no header end, buffer ≤ 200000] -> Incomplete; [header end and Content-Length] -> Complete at header+4+length else Incomplete; [buffer or Content-Length above 200000] -> 413.
- [read error/timeout] -> close without response; [EOF before parse] -> 400.
- Parse [exact `GET /health`/`GET /status` or `POST /stop|/speak|/pause|/resume|/seek` with trailing space] -> route; anything else including query strings -> 404; short body -> 400.
- Responses -> always `Connection: close`, write error ignored.
  Effects: Explicit `RequestState` enum; docs give limits and error table, omit timeout closure, early 413 and EOF-to-400 asymmetry.
  Reset and error: As above; timeout closes without response.
  Code: `src-tauri/src/control_server.rs:140-174`; `src-tauri/src/control_server.rs:276-280`; `src-tauri/src/control_server.rs:654-671`; `src-tauri/src/control_server.rs:705-782`; `src-tauri/src/control_server.rs:933-960`.
  Docs: `docs/features/external-control/data.md:27-36`; `docs/features/external-control/data.md:50-70`; `docs/features/external-control/flows.md:91-95`.

#### CT-03 Request id registry and tombstones

Status: partial.
Initial state: Absent.
Transitions:

- Register [new id] -> Live entry with sequence; [Cancelled tombstone] -> Cancelled, speak answers cancelled without synthesis; [Live or Finished] -> Duplicate 409.
- Live -> cancel [id] -> Cancelled with `stopped_playback` decided under the owner lock; [Finished] -> AlreadyFinished; [Cancelled] -> AlreadyCancelled.
- Unknown cancel -> inserts Cancelled tombstone and returns Preempted.
- Ticket drop -> Live becomes Finished, Cancelled unchanged; errored speak -> still drops ticket.
- Prune [older than 15 min] or oldest settled beyond 1024 -> removes entries and cancelled sequences; Live -> never evicted.
- Reading id -> attaches once at abort-scope begin and stays queryable in every phase.
  Effects: `Phase`, `Registration`, `StopOutcome` explicit enums; docs cover phases and pruning, omit Finished-id duplicate behaviour and attachment lookup.
  Reset and error: Drop/unknown-cancel/prune as above; Live never evicted.
  Code: `src-tauri/src/speak_requests.rs:40-45`; `src-tauri/src/speak_requests.rs:63-86`; `src-tauri/src/speak_requests.rs:122-145`; `src-tauri/src/speak_requests.rs:153-174`; `src-tauri/src/speak_requests.rs:189-238`; `src-tauri/src/speak_requests.rs:256-289`; `src-tauri/src/speak_requests.rs:555-584`.
  Docs: `docs/features/playback/states.md:50-73`; `docs/features/external-control/states.md:16-37`; `docs/features/external-control/data.md:78-80`.

#### CT-04 Scoped stop arbitration

Status: partial.
Initial state: Scoped stop.
Transitions:

- `REGISTRATION_LOCK` [shared with register/interrupt] -> `speak_requests::cancel` under owner lock.
- Unknown -> Preempted tombstone; Live -> compare attached reading with current owner, mark Cancelled and `stopped_playback`, insert cancelled sequence, invoke `stop_all_audio` only on owner match; Finished/Cancelled -> no stop.
- After cancel -> any recorded reading emits `playback-reading-dropped` even if not owner or already settled; emit failure warns; reply always 200 with outcome string.
- Cancel before register -> arriving speak returns cancelled; stop path cannot be interrupted.
  Effects: Docs give outcomes and owner-only stop, omit lock serialization, dropped-event gating and callback order.
  Reset and error: As above; stop cannot be interrupted.
  Code: `src-tauri/src/control_server.rs:177-214`; `src-tauri/src/speak_requests.rs:189-228`; `src-tauri/src/speak_requests.rs:413-425`; `src-tauri/src/commands/playback.rs:72-77`.
  Docs: `docs/features/external-control/states.md:37-37`; `docs/features/external-control/flows.md:64-67`; `docs/features/playback/flows.md:165-169`.
  Note: Secondary for request cancellation identity (SY-04 canonical); CT-04 owns lock serialization and arbitration; invokes the stop path owned by CT-14.

#### CT-05 Speaker ownership projection

Status: partial.
Initial state: No owner (0).
Transitions:

- `claim_playback(reading, aborted, emit)` under owner lock [not aborted] -> current=reading and emit; [aborted] -> false, no emit; reading 0 -> clears the owner for unscoped or history audio.
- Webview `playback-started` [nonzero reading] -> `claim_audible` sets current; `playback-finished` [nonzero] -> release only when still current; null/zero events -> leave owner alone.
- Scoped cancel and transport dispatch -> take owner then registry locks; emitted batch audio -> claims before emit, streamed audio -> claims when audible.
  Effects: Docs describe ownership for controls and a batch/stream timing finding, omit clear semantics, null/zero handling and lock order.
  Reset and error: Reading 0 clears; aborted claim returns false with no emit.
  Code: `src-tauri/src/speak_requests.rs:292-364`; `src-tauri/src/speak_requests.rs:439-457`; `src-tauri/src/speak_requests.rs:531-553`; `src-tauri/src/playback_signal.rs:205-230`; `src-tauri/src/commands/tts/synthesis.rs:511-533`; `src-tauri/src/commands/playback.rs:241-241`.
  Docs: `docs/features/external-control/states.md:18-37`; `docs/features/playback/states.md:129-130`; `docs/features/playback/flows.md:75-88`.

#### CT-06 Speak option application and interrupt preemption

Status: partial.
Initial state: Speak body.
Transitions:

- `validate_speak_options` [bad engine/effect] -> 500 before registry.
- Register under `REGISTRATION_LOCK`, read `on_retrigger` [Interrupt and not file-output enabled with nonempty directory] -> `do_abort_synthesis` under lock then local generation = old+1, else -> current generation; poisoned config lock -> chooses queue mode.
- `speak()` revalidates engine/effect, validates engine-only requests then discards engine while still saving config; effect -> mutates active profile `enabled = effect != none` and `active_effect`, saves config; missing active profile -> skips mutation but still saves.
- Save error -> returns 500 after an interrupt already stopped playback; text -> then capped to `trigger.max_text_length` before `speak_now_for_request`.
  Effects: Docs list config writes and interrupt condition, omit revalidation, no-profile save, abort-before-config ordering and generation arithmetic.
  Reset and error: Save error after abort; generation arithmetic as above.
  Code: `src-tauri/src/control_server.rs:258-269`; `src-tauri/src/control_server.rs:288-342`; `src-tauri/src/control_server.rs:344-352`; `src-tauri/src/control_server.rs:448-466`; `src-tauri/src/control_server.rs:838-890`.
  Docs: `docs/features/external-control/data.md:86-93`; `docs/features/external-control/flows.md:43-47`.
  Note: Secondary for speak admission (SY-01 canonical); CT-06 owns option validation and preemption.

#### CT-07 Blocking and detached speak completion wait

Status: partial.
Initial state: Speak -> ticket registration.
Transitions:

- wait=true -> acquires the global wait lock through `until_cancelled_or_aborted`; cancellation while queued -> returns Cancelled; wait=false -> skips the lock.
- Waiter -> subscribes after the lock; pre-start cancellation/global abort -> returns Cancelled.
- Speak raced [wait=false] every 25 ms against `is_audible` -> Done continues normally, Audible answers Spoken and detaches the rest of speak plus finish tracking.
- After speak: wait=false -> answers immediately and tracks the ticket until finish/cancel (no tracking without a request id); wait=true -> waits for finish, cancel/abort or 600 s timeout, timeout logs and still answers Spoken.
- Cancelled path -> calls `settle_cancelled`, waiting up to 2 s only when the stop owned playback; global abort -> skips settling.
  Effects: Explicit `SpeakOutcome` enum; docs cover serialization, wait and timeout, omit audible race, settle bound, detached tracking and timeout success.
  Reset and error: Timeout still answers Spoken; settle bounded 2 s only on owner stop.
  Code: `src-tauri/src/control_server.rs:399-576`; `src-tauri/src/control_server.rs:578-601`; `src-tauri/src/control_server.rs:603-652`; `src-tauri/src/control_server.rs:474-496`.
  Docs: `docs/features/external-control/flows.md:48-62`; `docs/features/external-control/data.md:33-33`; `docs/features/external-control/states.md:18-37`.
  Note: Secondary for finish-wait subscription (PB-21 canonical); CT-07 owns blocking/detached wait.

#### CT-08 Scoped pause/resume/seek dispatch

Status: partial.
Initial state: POST `/pause`/`/resume` -> validated request id; `/seek` -> id plus nonzero delta within ±60000.
Transitions:

- Handler -> `dispatch_to_owner`: loop `try_run_if_owner` under owner lock.
- [live and attached reading equals current] -> run emit under lock, return true; [live nonowner] -> sleep 25 ms until 2 s deadline; [unknown/finished/cancelled] -> false immediately; timeout -> false.
- Emit `playback-pause`, `playback-resume` or `playback-seek`; emit errors warn.
- Reply -> 200 with outcome equal to action if ran else `not_playing`, echoing supplied id.
  Effects: Internal `OwnerCheck` enum; docs give 2 s ownership wait, polling and outcomes, omit non-live fast path, lock-held emit and seek validation.
  Reset and error: Timeout/unknown/finished/cancelled -> false/not_playing.
  Code: `src-tauri/src/control_server.rs:215-239`; `src-tauri/src/control_server.rs:681-695`; `src-tauri/src/control_server.rs:809-832`; `src-tauri/src/speak_requests.rs:459-553`; `src-tauri/src/commands/playback.rs:38-66`.
  Docs: `docs/features/external-control/data.md:44-46`; `docs/features/external-control/data.md:59-60`; `docs/features/external-control/flows.md:69-73`; `docs/features/playback/flows.md:90-137`.
  Note: Canonical for scoped pause/resume/seek dispatch; CT-13 maps here for the browser bridge equivalent.

#### CT-09 Control acceptance versus playback execution

Status: undocumented.
Initial state: Transport event reaches store.
Transitions:

- Pause [already paused or not playing] -> no-op; else -> scheduler pause or element pause with idle park.
- Resume [not paused] -> no-op; else -> scheduler resume or `playAudio`.
- Seek [zero/nonfinite] -> no-op; else -> scheduler skip or element seek (with a 120 ms gap, except a forward skip past the end of a playing fragment) or previous-fragment rewind.
  Effects: Rust has already answered the action from ownership alone; there is no execution result or acknowledgement event, emit failure only warns, and browser pause and resume emit the same events without an ownership gate, while browser seek emits `playback-seek-to`.
  Reset and error: Outcome says paused/resumed/seeked even when the store ignores it; docs describe store transitions and ownership claim, not this missing acknowledgement or reply-state divergence.
  Code: `src/lib/stores/playback-store.svelte.ts:1697-1761`; `src/lib/stores/playback-store.svelte.ts:1819-1854`; `src/lib/stores/playback-store.svelte.ts:1986-1996`; `src-tauri/src/control_server.rs:681-695`; `src-tauri/src/commands/playback.rs:46-66`; `src-tauri/src/browser_bridge.rs:952-1005`; `src/lib/stores/playback-store.svelte.ts:51-51`; `src-tauri/src/control_server.rs:200-238`.
  Docs: `docs/features/playback/states.md:99-113`; `docs/features/external-control/data.md:59-60`.

#### CT-10 Offline render segment

Status: undocumented.
Initial state: POST `/render`.
Transitions:

- Transport headers checked [Origin absent, one numeric loopback Host, `X-CopySpeech-Render: 1`] else 403; a header line without a colon -> 400.
- Body parsed with unknown fields denied and validated [1..4000 UTF-16 units, nonempty profile id] else 400.
- Handler [peer not loopback] -> 403; app async mutex `try_lock` [busy] -> 409 synthesis busy.
- Clone config, enter `render_segment`: queued-gate `try_render_turn` [held] -> 409 reading busy; helper abort scope; profile lookup [missing] -> 400; sanitize [empty] -> 400; post-process; text [empty or over 4000] -> 400; paginate optionally.
- Per part [aborted] -> 409 cancelled, synthesis failure -> 500, empty/cancelled -> 500, cumulative > 32 MiB -> 413, non-native engine -> drops captions.
- Concat failure or WAV ≤ 44 bytes or > 32 MiB -> 500; reply JSON with base64 WAV, text, captions, engine, voice, profile, speed, pitch.
  Effects: No history or config write; docs README describes offline narration and 409 busy/cancelled; the data routes table omits the route.
  Reset and error: Error ordering as above; no writes.
  Code: `src-tauri/src/control_server.rs:240-257`; `src-tauri/src/control_server.rs:718-744`; `src-tauri/src/control_server.rs:770-775`; `src-tauri/src/commands/tts/synthesis/render.rs:5-123`; `src-tauri/src/commands/tts/queued_gate.rs:73-80`.
  Docs: `docs/features/external-control/README.md:21-29`; `docs/features/external-control/data.md:38-50`.
  Note: Secondary for reading turn (SY-03 canonical); CT-10 owns the render segment.

#### CT-11 Bundled CLI client

Status: undocumented.
Initial state: Invocation.
Transitions:

- Parse cmd/subcmd/rest; base from `COPYSPEECH_CONTROL_ADDR`/`COPYSPEAK_CONTROL_ADDR` with http default.
- Request fetch [network failure] -> exit 1 unreachable; [non-OK] -> exit 1 body/status; empty body -> null else JSON parse (invalid JSON throws).
- `health` -> GET; `stop` [optional `--request-id` value checked against option names] -> POST `/stop` with optional id.
- `speak` -> stdin or filtered joined args [blank] -> exit 1, sends `text`, `profile`, `persist_selection`, `post_process`, `wait`, `request_id`; reply `cancelled` -> prints cancelled else ok, and `--ack` still writes a 10 ms silent WAV after either result; no profile resolution.
- `profiles`/`engines`/`voices` -> call absent server routes and exit 1 through the non-OK path; help -> exits 0.
  Effects: Docs name the routes and missing routes, omit cancelled ack, payload projection and local exit behaviour.
  Reset and error: Exit codes as above; invalid JSON throws.
  Code: `scripts/copyspeech.mjs:5-31`; `scripts/copyspeech.mjs:33-56`; `scripts/copyspeech.mjs:67-97`; `scripts/copyspeech.mjs:98-164`; `scripts/copyspeech.mjs:165-190`.
  Docs: `docs/features/external-control/flows.md:87-89`; `docs/features/external-control/README.md:19-29`.

#### CT-12 CLI child process slot and kill

Status: partial.
Initial state: Thread-local preview flag initially false.
Transitions:

- Spawn [child ok] -> `track_process_in`: [preview] returns no guard, else stores pid in `ACTIVE_CLI_PID`.
- Blocking `wait_with_output`; guard drop compare-exchange -> clears only its own pid; spawn/wait error -> Unavailable.
- Abort caller -> runs `kill_active_process`: swap slot to 0 then `taskkill /F /T /PID` on Windows or `kill -9` on Unix, ignoring kill result; a process tracking during the kill keeps its new slot.
- Health check -> uses blocking `cmd.output()` without slot tracking.
- Success -> reads output/sidecar and skips prewarm when preview or reading scope aborted.
  Effects: Docs note pid storage for abort, temp cleanup and prewarm skip, omit slot clearing race, preview exclusion and ignored kill errors.
  Reset and error: Spawn/wait error Unavailable; kill result ignored; guard clears only own pid.
  Code: `src-tauri/src/tts/cli.rs:24-36`; `src-tauri/src/tts/cli.rs:60-114`; `src-tauri/src/tts/cli.rs:648-717`; `src-tauri/src/tts/cli.rs:865-870`; `src-tauri/src/tts/cli.rs:919-925`.
  Docs: `docs/features/engines/flows.md:81-123`; `docs/features/playback/flows.md:173-179`.
  Note: Secondary for the kill trigger (SY-04 canonical); CT-12 owns the child slot.

#### CT-13 Browser control dispatch

Status: partial.
Initial state: Control frame.
Transitions:

- Bridge command lock; session id is `reading_id` or `trigger_id`; unknown session -> silent ok.
- `can_control` requires not cancelled and client among recipients (reading: any, trigger: automatic only) else -> silent.
- pause/resume/skip -> emit matching `playback-*` events without owner check.
- seek [reading kind only, offset present, resolvable fragment/position] -> requests `SEEK_FILL` then emits `playback-seek-to` with session id.
- stop -> global `do_abort_synthesis` then `finish_session` Cancelled; new start/install -> cancels previous sessions; control -> has no reply frame.
  Effects: Docs list actions and stop/new-start, but the playback flow says companion controls follow the owner; recipient gating, trigger seek drop and absent owner gate are not described.
  Reset and error: New start/install cancels previous sessions; control has no reply.
  Code: `src-tauri/src/browser_bridge.rs:933-1021`; `src-tauri/src/browser_bridge.rs:1146-1159`; `src-tauri/src/browser_bridge.rs:1357-1373`; `src-tauri/src/browser_bridge.rs:1581-1594`.
  Docs: `docs/features/browser-companion/flows.md:126-132`; `docs/features/browser-companion/states.md:40-65`; `docs/features/playback/flows.md:90-92`.
  Note: Secondary to CT-08 for pause/resume/seek dispatch and to SY-04 for stop; CT-13 remains for bridge recipient gating and trigger-seek rejection.

#### CT-14 Desktop playback IPC surface

Status: partial.
Initial state: Registered commands.
Transitions:

- `stop_speaking` -> `playback-stop` event plus Rodio stop and clear entry, no abort generation or registry cancellation.
- `abort_synthesis` -> global abort (SY-04).
- `toggle_pause` -> toggle event flipping store plus Rodio toggle; `skip_forward`/`skip_backward` -> Rodio only; `get_playback_state` -> Rodio state.
- `play_history_entry` -> claims unscoped playback and emits one anonymous fragment [missing entry, missing file, unreadable or empty errors].
- Frontend -> invokes only `stop_speaking` (recent history) and `abort_synthesis` (Play stop); other transport commands -> no `src` caller found.
  Effects: Explicit `PlaybackState` stays idle as far as the searched source shows: no producer of play was found in `src`. Competing projection: UI stop emits finished but leaves the control request Live and synthesis running unless abort is also invoked; toggle event can flip explicit pause state.
  Reset and error: Docs cover UI Stop then abort and idle player finding, omit `stop_speaking` scope and unused command surface.
  Code: `src-tauri/src/commands/playback.rs:19-26`; `src-tauri/src/commands/playback.rs:72-107`; `src-tauri/src/commands/playback.rs:109-161`; `src-tauri/src/commands/playback.rs:180-259`; `src/lib/components/play-page.svelte:455-455`; `src/lib/components/recent-history.svelte:143-143`.
  Docs: `docs/features/playback/flows.md:139-185`; `docs/features/playback/states.md:112-112`; `docs/features/playback/states.md:136-136`.
  Note: Secondary to SY-04 for abort, PB-22 for sink/PlaybackState, and CT-04 for stop arbitration; CT-14 remains for the desktop IPC surface and competing projection.

## Deduplication and shared owners

No ID or fact is deleted. Each row names an ID that overlaps another owner and the canonical ID for the shared lifecycle; the secondary entry remains in the catalog for its unique facts and carries a "Note:" line. There are **25 overlap mappings** touching **21 secondary IDs**, leaving **124 primary owners** out of 145 catalogued IDs. The canonical entry is the one that holds the shared lifecycle's state; each fact is written in one of the two entries.

| Secondary / overlapping ID | Canonical ID | Shared lifecycle                                       | Reason                                                                                                               |
| -------------------------- | ------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| BR-18                      | IN-02        | Matched double-copy pair -> speak-request with trigger | IN-02 owns pair consumption and emission; BR-18 keeps the bridge-side trigger session.                               |
| BR-16                      | PB-10        | Deferred seek target parked in the playback store      | PB-10 owns the park/retry target; BR-16 owns offset bounds, click validation and bridge dispatch.                    |
| BR-17                      | PB-10        | Pending seek cleared on session mismatch               | Same deferred-target lifecycle; BR-17 owns audio-session binding.                                                    |
| HS-15                      | PB-04        | Replay claim/restore into Play                         | PB-04 owns restore and edit-buffer replacement; HS-15 owns the history-row claim and stop toggle.                    |
| HS-15                      | PB-13        | Terminal attribution on stop/clear                     | PB-13 owns session-bound terminal labels; HS-15 only reserves the reading id.                                        |
| HS-16                      | PB-22        | Busy guard reads the Rust player                       | HS-16's refusal reads player state whose production sender is PB-22 (latent).                                        |
| HS-17                      | PB-22        | Playing-entry id never set                             | No path was found that lets the delete fence match: only the sink-side entry id exists and no Some writer was found. |
| HS-11                      | HS-09        | Refresh triggers the store load                        | HS-09 owns load/error/loading state; HS-11 owns listener registration and gate cache.                                |
| CT-04                      | SY-04        | Request cancellation identity observed by abort scopes | SY-04 owns generation/request identity; CT-04 owns lock-serialized arbitration and owner-only stop.                  |
| CT-06                      | SY-01        | Speak admission through the shared synthesis path      | SY-01 owns admission waits; CT-06 owns option validation and interrupt preemption.                                   |
| CT-07                      | PB-21        | Finish-wait subscription lifetime                      | PB-21 owns weak registration/poll; CT-07 owns blocking and detached wait semantics.                                  |
| CT-10                      | SY-03        | Offline render takes the queued-gate turn              | SY-03 owns turn pressure; CT-10 owns the render segment and error ordering.                                          |
| CT-12                      | SY-04        | CLI child kill triggered by abort                      | SY-04 owns cancellation; CT-12 owns the pid slot and kill mechanics.                                                 |
| CT-13                      | CT-08        | Scoped pause/resume/seek dispatch                      | CT-08 owns the owner-wait/emit semantics; CT-13 owns bridge recipient gating and trigger-seek rejection.             |
| CT-13                      | SY-04        | Bridge stop calls global abort                         | SY-04 owns global cancellation; CT-13 only dispatches it and finishes the session.                                   |
| CT-14                      | SY-04        | `abort_synthesis` is global abort                      | SY-04 owns abort; CT-14 lists the IPC surface.                                                                       |
| CT-14                      | PB-22        | `PlaybackState` / toggle belong to the Rust sink       | PB-22 owns sink presence/state; no play producer exists.                                                             |
| CT-14                      | CT-04        | `stop_speaking` / `stop_all_audio` is the stop action  | CT-04 owns scoped stop arbitration; CT-14 owns the desktop stop command surface and competing projection.            |
| CF-08                      | CF-05        | Imported draft enters autosave                         | CF-05 owns debounce/timer ownership; CF-08 owns import validation.                                                   |
| CF-13                      | SY-13        | Local probe result classification                      | SY-13 owns the one-shot clip probe; CF-13 owns UI test arbitration.                                                  |
| IN-12                      | SY-05        | Synthesis busy bit projected to tray Stop              | SY-05 owns the busy flag; IN-12 owns tray precedence and icon-pair caching.                                          |
| DT-03                      | DT-04        | Reopen/show/focus of the main window                   | DT-04 owns visibility truth table; DT-03 owns activation/reopen routing.                                             |
| DT-04                      | IN-11        | Tray availability precondition for hidden start/close  | IN-11 owns tray reachability transaction; DT-04 owns window hide/exit.                                               |
| DT-16                      | DT-15        | Duck journal restore as exit of the duck epoch         | DT-15 owns epochs; DT-16 owns journal and volume-restore ownership.                                                  |
| DT-19                      | DT-18        | Bluetooth reservation slot under the playback handoff  | DT-18 owns the Rust Bluetooth slot; DT-19 owns rendered-audio handoff and element fallback.                          |

Placement ownership (not an overlap mapping, not counted in the 25 rows or 21 secondaries):

| ID    | Owner file                         | Reason                                                                                            |
| ----- | ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| SY-09 | `docs/features/playback/states.md` | Post-process is the synthesis gate; no other ID overlaps it. Text preparation has no `states.md`. |

Audit notes on the stated overlaps:

- **Bluetooth and ducking.** In these inventories the only owners are DT-15 (duck epochs), DT-16 (volume restoration), DT-18 (Bluetooth reservation) and DT-19 (Bluetooth handoff). No PB entry and no CF entry claims ducking or Bluetooth: the settings inventory's CF-11 is the effects editor/preview, and the playback inventory contains no duck or Bluetooth machine. The overlap is with the existing baseline prose (`docs/features/playback/data.md:78-93`, `docs/features/playback/README.md:44-46`, `docs/features/playback/data.md:95-97`) and with the audio row of `10-gaps.md`, so the dedup register maps DT-16 -> DT-15 and DT-19 -> DT-18 and leaves the playback-baseline overlap for the implementation plan. This is recorded rather than silently remapped.
- **Tray and HUD input versus desktop display.** Tray machines are IN-11, IN-12 and IN-13; main-window display is DT-03 and DT-04; HUD display is DT-10 through DT-14. No HUD input machine exists in the inventories (the HUD has no inventoried input handler). The real overlaps are IN-11 with DT-04 and DT-03 with DT-04, both mapped above.
- **Synthesis versus control-server speak/render/cancellation.** CT-06 maps to SY-01 (admission), CT-10 to SY-03 (turn gate), and CT-04/CT-12/CT-13/CT-14 to SY-04 (cancellation). Control-only lifecycles (registry, locks, HTTP admission, CLI client) remain primary.
- **Kill and stop paths.** PB-12 is the playback-stream stop fence; PB-13 terminal attribution; SY-04 global abort and generation; CT-04 scoped stop arbitration; CT-12 CLI child slot; CT-13 bridge stop; CT-14 desktop IPC stop; HS-15 row stop toggle. The stop _action_ surfaces are shared and mapped; the guards and attribution remain distinct and are not collapsed.
- **Fact audit.** Secondary entries keep their own facts and name the canonical ID in a "Note:" line. The BR-18/IN-02 split puts pair consumption in IN-02 and the bridge-side session in BR-18; no secondary entry was emptied.

## Coverage gaps

Condensed from `10-gaps.md` at `c42b01a`. Static file inventory: **274 runtime source files in 27 areas** compared against the nine `docs/features/*/states.md` files (933 lines). Coverage in that file is judged on `states.md` alone; where the same behaviour is documented in `flows.md`, `data.md` or `README.md`, that is noted so a documentation-location gap is distinguishable from an unknown behaviour. Its counts: **4 areas covered** (16 files), **17 areas partially covered** (180 files), **6 areas absent** (78 files); **9 of 10 feature directories** have a `states.md` (`text-preparation` has README/data/flows only). By directory: `src-tauri/src` 92, `src/lib` 119, `src/routes` 16, `browser-extension` 15, `browser-native-host` 5, `scripts/engines` + wrapper lib 15, installer/uninstaller scripts 8, `scripts/copyspeech.mjs` 1, `site` 3. Excluded from the 274: 111 shadcn-derived UI primitives (`src/lib/components/ui/**`), 9 Crowdin locale bundles, all tests and test fixtures, `dist`/`target`/`node_modules`/`bun.lock`/`Cargo.lock`, binary assets, build/manifest configuration, developer tooling (`scripts/bench/**`, `scripts/test-*`, `scripts/lint*`, `tools/**`, etc.), Python bytecode caches, third-party Readability/pdf.js, and documentation/review artifacts.

Absent areas (6, 78 files):

1. Cloud TTS providers (`src-tauri/src/tts/http.rs`, `elevenlabs.rs`, `elevenlabs_timing.rs`, `openai.rs`, `cartesia.rs`, `fish.rs`, `google.rs`, `microsoft.rs`, `mistral.rs`, `xai.rs`; 10 files): per-provider request state, error/finality, streaming claim, mid-stream alignment loss.
2. Text preparation (`src-tauri/src/sanitize/{mod,cleanup,markdown,tts_normalize}.rs`, `post_process/mod.rs`, `commands/post_process.rs`; 6 files): no `docs/features/text-preparation/states.md`; pipeline, gates and failure paths have no state view.
3. Secrets and `.env` (`src-tauri/src/secrets.rs`; 1 file): lookup order, env-wins-over-config, legacy Windows fallback, no write-back.
4. Browser registration, staging and native host (`browser_registration.rs`, `browser-native-host/src/{lib,main}.rs`, `install-linux.sh`, 2 host manifests; 6 files): staging/copy, registry writes, host framing/exit states, dev-versus-release gating.
5. Webview shell, i18n, landing/web build (`routes/+layout*`, `layout-startup.ts`, `routes/poem`, `i18n/*`, `models/*`, `utils/*`, `components/landing/*`, `layout/*`, `icons/*`, gates; 52 files): layout startup/navigation, i18n runtime, web-mode branch, analytics, landing components.
6. Static landing site (`site/index.html`, `site/landing.js`, `site/landing.css`; 3 files): theme toggle, marquee, glide, parallax; no product lifecycle, a bookkeeping gap.

Notable findings listed in `10-gaps.md`, with its citations:

- **Provider alignment loss is undocumented.** `src-tauri/src/tts/elevenlabs_timing.rs:25` starts `alignment_active` true, set false at `src-tauri/src/tts/elevenlabs_timing.rs:147` on the first record without alignment, so captions degrade for the rest of that stream; no docs file mentions `alignment_active`, `audio_only_records` or "alignment loss". `src-tauri/src/tts/openai.rs:254` `backend_for_model` selects a different backend for `gpt-4o-mini-tts`; `src-tauri/src/tts/elevenlabs.rs:342` "API key is missing" and the 402/paid-plan mapping (`docs/features/engines/flows.md:166`) are unstated as states.
- **Batch retry, transient classification and no cross-provider fallback are absent from states.md.** `src-tauri/src/commands/tts/synthesis.rs` `synthesize_async` `src-tauri/src/commands/tts/synthesis.rs:88`, `transient_synthesis_error` `src-tauri/src/commands/tts/synthesis.rs:177`, `retry_synthesis` `src-tauri/src/commands/tts/synthesis.rs:212`; `src-tauri/src/tts/mod.rs:127` `failure_is_final` default false; `src-tauri/src/tts/edge.rs:371` only override, backed by `refused` at `src-tauri/src/tts/edge.rs:312`. Attempt 1 + 2 retries, 500 ms then 1 s backoff, abort polled every 50 ms at `src-tauri/src/commands/tts/synthesis.rs:242`, classification by 429/500/502/503/504 token or phrase list at `src-tauri/src/commands/tts/synthesis.rs:185-207`, streaming never retried at `src-tauri/src/commands/tts/synthesis.rs:82-87`. No provider-to-provider fallback was found in `src-tauri/src/tts/` (only the Edge ladder at `src-tauri/src/tts/edge.rs:48-52` and the Wayland poll fallback); that absence is itself undocumented. Lives in `docs/features/engines/flows.md:124-168` and SY-14; states.md alone sees only `docs/features/engines/states.md:83`.
- **JIT pagination and the reading gate are absent from states.md.** `src-tauri/src/commands/tts/jit.rs` (247 lines) and `src-tauri/src/commands/tts/queued_gate.rs` (140 lines); intent comments at `src-tauri/src/commands/tts/jit.rs:1-12` and `src-tauri/src/commands/tts/queued_gate.rs:1-14`; described in `docs/features/playback/flows.md:90-137` and `docs/features/playback/README.md:103-104`, and in SY-07/SY-08; `docs/features/playback/states.md` mentions only the paused-held fragment.
- **Text preparation has no states file.** `docs/features/text-preparation/` has README, data and flows only; the sanitize -> paginate -> LLM post-process -> emote spans -> text map pipeline has no state view (no entry/error/fallback states for the LLM path, no cleaned-versus-raw swap, no emote-span survival).
- **Configuration migrations, legacy rewrite and adjacent state files are partial.** `docs/features/settings-profiles/states.md:13` says "The config has no formal state machine"; in fact schema versions 2->8 run in order at load (`src-tauri/src/config/mod.rs:390-419`), the loader keeps saved `schema_version` (`src-tauri/src/config/tts.rs:1712`), and reads rewrite legacy `CopySpeak` prefixes (`src-tauri/src/paths.rs:98`, called at `src-tauri/src/config/mod.rs:375`). No writer of `config.json` was found in the searched source other than `config::save` -> `save_to` (`src-tauri/src/config/mod.rs:442-465`); import goes through `set_config` -> same writer and `src-tauri/src/commands/config.rs:245` keeps `version` app-owned. Other persisted files each have their own writer with no state entry: `voices.json` (`src-tauri/src/commands/tts/voices.rs:250-251`), telemetry (`src-tauri/src/telemetry.rs:290`), duck state (`src-tauri/src/audio_duck.rs:74`), host manifests (`src-tauri/src/browser_registration.rs:190`), autostart entries (`src-tauri/src/autostart.rs:338`, `src-tauri/src/autostart.rs:584`), engine `manifest.json` (installer scripts).
- **Secrets and `.env` are absent.** `src-tauri/src/secrets.rs` `load_dotenv` `src-tauri/src/secrets.rs:16`, `resolve` `src-tauri/src/secrets.rs:104`; lookup order (exe-adjacent `.env`, then legacy `%LOCALAPPDATA%/CopySpeak/.env`), env-wins-over-config, the "key came from .env, UI cannot clear it" prompt (`src/routes/engines/+page.svelte:179-194`) and the absence of write-back. Documented only as fields (`docs/features/engines/data.md:79`, `docs/features/settings-profiles/data.md:81`).
- **Install supervision and installer scripts are partial.** `docs/features/install-and-updates/states.md:45-53` lists five names with no transitions and no script; unstated anywhere in states are the `[STEP]`/`[DONE]`/`[ERROR]` grammar (`scripts/lib/copyspeech-engine-install.sh:5-9`), manifest write (`scripts/lib/copyspeech-engine-install.sh:230-247`), broken-partial-install reset when `pyproject.toml` exists without `manifest.json` (`scripts/lib/copyspeech-engine-install.sh:125`; PS `scripts/lib/copyspeech-engine-install.ps1:266`), uv bootstrap (`scripts/lib/copyspeech-engine-install.sh:53`), CUDA add/test (`scripts/lib/copyspeech-engine-install.sh:157`, `scripts/lib/copyspeech-engine-install.sh:192`) and uninstall keep-models leaf list (`scripts/uninstall-engine.sh:96-98`). `05-settings.md` CF-16..CF-20 carry these as partial.
- **Engine wrapper scripts are partial.** Only `docs/features/engines/states.md` cites `copyspeech-kokoro.py serve` for stdin-close exit; wrapper phases behind `READY 2` (venv/model load, first-synthesis warmup, per-request audio and `.captions.json` sidecar write, `{"ok":false}` frame) and the three fetch scripts' download/verify states are absent from states; SY-15/SY-16 cover the loop and timing accumulation and note the nine loops are not individually modelled.
- **Voice cache, credentials and health probes are partial.** `src-tauri/src/commands/tts/voices.rs:250-251` cache read/write/fallback, `src-tauri/src/commands/tts/credentials.rs:278` credential presence, cloud health probe and Edge's real one-word probe (`src-tauri/src/tts/edge.rs:360-368`, consuming Edge cooldown as E1), caption transport (`src-tauri/src/tts/captions.rs:308` sidecar write, `src-tauri/src/tts/stream.rs` collection) are not in states.
- **Audio ducking, routing, PulseAudio and Bluetooth are partial.** Only `src-tauri/src/audio/player.rs` is cited; duck epochs and volume restore (`src-tauri/src/audio_duck.rs:74` persists state), Linux sink reconcile (`src-tauri/src/audio_route.rs:1-8`), `pactl` fallback (`src-tauri/src/pulse.rs:1-6`) and cancellable Bluetooth batch (`src-tauri/src/bluetooth.rs:1-2`) are not in states; DT-15..DT-19 hold them.
- **Browser registration, staging and native host are absent.** `docs/features/browser-companion/states.md` frontmatter names four files and omits `src-tauri/src/browser_registration.rs`; no section covers `ensure_companion_staged` `src-tauri/src/browser_registration.rs:96`, recursive `sync_companion_dir` `src-tauri/src/browser_registration.rs:120`, the release-only gate and skip when the host is absent (`ensure_browser_registrations` `src-tauri/src/browser_registration.rs:155`, debug returns early), host manifest writes (`src-tauri/src/browser_registration.rs:190`), AppImage transient-path handling, or host lifetime (stdin EOF exit, `MAX_FRAME = 256*1024` in `browser-native-host/src/lib.rs`, pipe reconnect). `docs/features/browser-companion/flows.md:20-26` has an "Install and register" flow.
- **Browser extension beyond port/PDF is partial.** Not in states: selection bubble (`browser-extension/src/selection-bubble.ts:1-5`), anchor mapping and invalidation (`browser-extension/src/anchor.ts:1-10`), word glide (`browser-extension/src/glide.ts:1-6`, `MARK_TRANSITION_MS=120`), control relay (`browser-extension/src/relay.ts:1-5`, `CONTROL_URL`, `RELAY_MAX_BODY`), options permission flow (`browser-extension/src/options.ts:1-8`, `allSites`), Readability extraction (`browser-extension/src/reader.ts:1-6`).
- **External control CLI and relay surface are partial.** Server lifecycle is covered; the shipped CLI (`scripts/copyspeech.mjs:5-9`, env addresses with `127.0.0.1:43117` default, own exit codes) and the `/status` shape consumed by the extension relay are unstated.
- **Webview engine management and onboarding UI are partial.** Only profile selection is in states; unstated are first-run routing and the onboarding completion gate (`src-tauri/src/commands/onboarding.rs:93` `has_config`), install dialog single retry, voice browser paging/search, `uv-notice`, profile import/export dialogs, companion setup choice (`05-settings.md` CF-07, CF-13, CF-14..CF-19).
- **Webview stores beyond playback/HUD/listening are partial.** Unstated: synthesis state projection (SY-05), auto-save ownership and 800 ms debounce (CF-05), save bar, effect DSP selection and wet/dry (`src/lib/effects-gate.ts`, `src/lib/stores/playback/effects/registry.ts`, CF-11), time-stretch, analyser wiring (PB-15).
- **Webview settings and effects UI are partial.** Only trigger files are cited; unstated: page-copy dirty/save/autosave (CF-03..CF-05), import/export and JSON export (CF-08..CF-10), advanced/history/pagination/playback/post-process/sanitization tabs, idle-shutdown, effects editor/preview and the experimental gate redirect (`src/routes/effects/+page.svelte:7-11`).
- **Webview play, history and HUD UI are partial.** Play intent/restore (PB-02/PB-04), global player binding (PB-01), history bulk actions/search, HUD subcomponents, waveform and virtual list; `docs/features/captions-hud/states.md` cites `hud-overlay` and `hud-store` but not children.
- **Webview shell, i18n, landing web build and static site are absent.** `docs/features/trigger/states.md` cites only `layout-startup.ts`; nothing describes layout startup/teardown (`isHudWindow`), first-run routing, the web-mode build (`COPYSPEECH_WEB` at `vite.config.js:93`), Rybbit analytics (`src/lib/utils/web-analytics.ts:1-4`), legacy history layout listeners, the poem page, or the static site (`site/landing.js:11` theme toggle, `site/landing.js:24` parallax, `site/landing.js:50` marquee, `site/landing.js:181` cubic-bezier glide).
- **Telemetry, log export and startup guards are partial.** `src-tauri/src/startup_data_guard.rs` veto appears only in DT-01; telemetry loads at `src-tauri/src/main.rs:140`, records per-backend/voice samples (`src-tauri/src/telemetry.rs:299`, saved at `src-tauri/src/telemetry.rs:290`) and answers estimates with no states mention; log rotation and `get_logs` export (`src-tauri/src/commands/logging.rs:6`), Linux child guard (`src-tauri/src/child_guard.rs:1-5`), autostart transaction (DT-08/DT-09) are unstated.
- **History's second manager and export writer are partial.** `src-tauri/src/history_manager.rs:3` has `#![allow(dead_code)]` and is registered but read by nothing (`docs/features/history-cache/data.md:159` says so); `save_text_file` export writer at `src-tauri/src/commands/files.rs:6`, registered at `src-tauri/src/main.rs:335`, is unstated.

## Evidence and limitations

**Citation spot-check results.** A throwaway Python checker (kept outside the repository tree in the Hermes runtime scratch directory, not in the repo) extracted every `path:line` or `path:start-end` citation from the nine inventories `02-playback.md` through `10-gaps.md`: **900 citations**, **837 unique path:line spans**. All resolved at `c42b01a` with `1 <= start <= end <= file line count`: **0 out-of-range, 0 reversed, 0 missing files** after suffix resolution for `10-gaps.md`'s shorthand paths (63 unique shorthand spans; four basename-ambiguous items - `data.md`, `flows.md`, two `main.rs` - were resolved by the surrounding sentence). All docs evidence spans in the eight per-area inventories also resolved. Ten representative docs spans were opened and read to confirm content (for example `docs/features/playback/states.md:136-136` states finding 5 about the idle Rust player; `docs/features/history-cache/states.md:43-43` states the playing-entry delete guard; `docs/features/engines/states.md:19-61` holds the daemon slot table T1-T13; `docs/features/captions-hud/states.md:52-59` describes HUD positioning). No source file was edited to make a citation fit.

**Corrected citations** (old span -> new span; reason):

| Entry | Old span                                          | New span                                                                      | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----- | ------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SY-09 | `src-tauri/src/commands/tts/synthesis.rs:35-48`   | `src-tauri/src/post_process/mod.rs:252-259`                                   | Semantic malformed citation: the old span is `post_process_for_profile` (template-id override), which contains neither the explicit `SkipReason` enum nor "queued passes false". `SkipReason` is declared at `src-tauri/src/post_process/mod.rs:252-259` (already inside the cited 248-305 range); "queued passes false" is at `src-tauri/src/commands/tts/synthesis.rs:2360`, inside the already-cited 2355-2386. No fact or clamp changed, only the right span is now used.               |
| SY-12 | `src-tauri/src/tts/stream.rs:37-115`              | `src-tauri/src/tts/stream.rs:37-46` and `src-tauri/src/tts/stream.rs:184-210` | Semantic: the old span is the `ChunkItem`/`ChunkStream` contract, `ChunkSink` and `spawn_stream` signature; it does not contain the entry's "empty or failed drain -> error" claim. That claim lives in `collect_speech` (`src-tauri/src/tts/stream.rs:184-210`: `Failed` -> Err, empty PCM -> Err). The `ChunkItem` definition at 37-46 is retained; the drain consumer itself is at `src-tauri/src/commands/tts/synthesis.rs:578-661`, `src-tauri/src/commands/tts/synthesis.rs:723-822`. |
| SY-12 | `src-tauri/src/commands/tts/synthesis.rs:578-665` | `src-tauri/src/commands/tts/synthesis.rs:578-661`                             | Precision: the old span runs four lines into `effect_streams_live`'s doc comment; `drain_chunk_stream` ends at line 661.                                                                                                                                                                                                                                                                                                                                                                    |

**Semantic audit scope.** The synthesis inventory was audited entry by entry against its cited spans, with special attention to spans in `src-tauri/src/tts` (`stream.rs`, `local_daemon.rs`, `cli.rs`): SY-12 (`src-tauri/src/tts/stream.rs:37-115`, corrected), SY-14 (`src-tauri/src/tts/local_daemon.rs:452-509` `prewarm` including `PREWARM_SEQ` supersession and pending/unsupported; `src-tauri/src/tts/local_daemon.rs:553-644` `try_stream` including consumer-drop daemon discard; `src-tauri/src/tts/cli.rs:648-677` `synthesize_with_captions` collection fallback), SY-13 (`src-tauri/src/commands/tts/health.rs:206-344`, `src-tauri/src/commands/tts/health.rs:426-466`), SY-05 (`src-tauri/src/commands/tts/helpers.rs:13-53`). Other synthesis spans were opened at their boundaries (`src-tauri/src/commands/tts/synthesis.rs:1287-1300`, `1375-1462`, `1425-1437`, `1462-1504`, `1572-1649`, `1673-1719`, `1762-1784`, `1911-1931`, `2090-2134`, `2190-2202`, `2252-2348`, `2355-2390`, `2425-2439`, `2480-2558`, `2599-2615`, `2713-2730`; `src-tauri/src/commands/tts/jit.rs:21-79`, `124-205`, `214-246`; `src-tauri/src/commands/tts/queued_gate.rs:22-59`, `74-90`; `src-tauri/src/commands/tts/synthesis/render.rs:45-50`; `src-tauri/src/post_process/mod.rs:248-305`; `src-tauri/src/abort.rs:25-121`) and matched to the described behaviour. Spot checks outside synthesis (for example `src-tauri/src/playback_signal.rs:36-50`, `198-225`, `src-tauri/src/audio/player.rs:17-30`, `src-tauri/src/commands/playback.rs:72-77`, `92-106`, `src-tauri/src/commands/history.rs:250-259`, `607-615`, `src-tauri/src/browser_bridge.rs:84-89`, `src-tauri/src/clipboard/mod.rs:195-220`, `src-tauri/src/audio_duck.rs:100-103`, `162-179`, `src-tauri/src/hud_layershell.rs:36-45`, `src-tauri/src/main.rs:255-261`, `src-tauri/src/bluetooth.rs:35-50`) were also opened and matched. A full line-by-line semantic re-reading of all 900 spans was not performed; the remaining spans passed the range check and a boundary/spot check only.

**Revision 2 changes.** The catalog text was edited after the first review: heading levels, new framing and vocabulary sections, the IN-02/BR-18 split, DT-16/DT-19 notes, HS-17, search-bounded wording, the CF-01 span (`371-410` to `371-425`, covering the v7 to v8 migration, rate clamp and version stamp) and the implementation plan.

**Unverified items.** No runtime, build, test, installer, app launch, HTTP request or config/secret inspection was performed. Not exercised: callback order, audibility, timers, OS event delivery, X11/Windows/macOS behaviour, compositor behaviour, browser APIs, OS pipes, provider timing, concurrency schedules, database/file-system races and dead-code reachability. The bulk of `src/lib/components/**`, `browser-extension/src/*` beyond the cited header/function lines, `src/lib/i18n`, `models/*`, `utils/*`, cloud provider files, static `site/*`, telemetry/logging, and installer scripts beyond the cited spans were not read line-by-line; those are marked partial or unverified in `10-gaps.md`. The 274-file/27-area counts and the 4/17/6 coverage split are taken from `10-gaps.md`, not re-inventoried. The catalog's classifications inherit the inventories' classifications; no severity is assigned. `10-gaps.md` itself notes that areas covered by `flows.md`/`data.md` are documentation-location gaps, not necessarily unknown behaviour.

**Review questions on possible interleavings** (framed as questions for the EGM review, not defects or observed failures):

- Can an event be delivered between the Rust startup publication barrier (DT-02) and the layout subscriptions (DT-06, DT-11), and is it lost or replayed?
- Does the shared flush bit in SY-03 let a first acquisition clear pressure for a second waiter; what ordering does a reviewer need to assume?
- If two SY-05 guards overlap (immediate before turn, queued after queue setup), can the first drop reset the busy bit while the second is still active?
- What does a stop issued during SY-09's queued post-process await produce on the wire, and does it differ from the immediate path's recheck?
- In SY-14, is the prewarm-superseded path distinguishable from the batch collection-error fallback in the state table, and does the slot diagram mislead a reader?
- Does a scoped stop (CT-04) or a browser stop (CT-13) leave a control request (CT-03) Live while the UI projects finished (CT-14)?
- Can CT-09 return `paused`/`resumed`/`seeked` for a store that ignored the event, and how should a reviewer classify that divergence?
- Do the latency/timing notes in the inventories (e.g. PB-11 stream contention, DT-15 lost-finish timeout, DT-18 synthetic play versus actual paplay output, HS-11 refresh ordering) describe possible interleavings only, without evidence of an observed failure in this commit?
- In SY-04, can a scope constructed before a stop remain stale after a new reading begins; what does that imply for CT-04's owner comparison?
- In HS-15/HS-16/PB-22, is the busy player guard reading a state that the production code can never set (latent), and should the docs say "latent" rather than "guard"?
- In BR-13/BR-14, does the delivered flag or ticker at 50 ms race a session replacement, and what does the baseline's "first cancelled swap" promise?
- In BR-16/PB-10, if a click-to-seek resolves before the matching fragment exists, which owner clears the parked target on session change or finish?
- Does DT-19's caption clock preference (native clock versus element readiness) change which state a reviewer must check when Bluetooth play is rejected?

**Limitations.** The catalog is exactly as strong as its nine static inventories: it inherits any missed transition in them, and it records guards in their wording rather than as formally verified predicates. The corrected citation rows do not imply the surrounding entries were fully re-derived from source. The nine `states.md` baselines remain the normative feature documentation until the implementation plan is carried out; this file is a review target, not a product change.
