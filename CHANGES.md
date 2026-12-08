# Changes

## v1.3.1 — 2026-12-08

- Cleaner Restore button icon (a standard undo arrow, same grey as the plugin icon).

## v1.3.0 — 2026-12-08

- **Erase without a selection box.** Scribble deletes exactly the strokes the
  scribble crosses (plus the scribble) directly, so no lasso selection
  appears, and nothing else inside the area is taken along. Needs the
  **file write** permission, asked once on the first erase; if you decline,
  erase falls back to the old lasso way.
- **Restore button instead of Undo.** The direct delete isn't recorded in the
  note's Undo (a Supernote limitation). Use the new **Restore erase** toolbar
  button to put the last erased strokes back. Only the last erase is kept,
  and only until the plugin restarts.
- Test builds 1.2.2–1.2.5 superseded.

## v1.2.5 (test build e) — 2026-12-08

- 1.2.4-d's dialog showed why the direct delete fell back: `deletePageElements`
  needs **FILE:WRITE** (error 1501). Scribble now declares FILE:WRITE and asks
  for it once, at the first erase that would use the direct delete. If you
  decline, erase still works through the lasso (with the selection box) and
  you aren't asked again until the plugin restarts.
- Fixed permission caching: per docs.supernote.com, `requestPermission`
  returns 1 = allow this time, 2 = always allow (the code had them swapped).
  Grants are now remembered only for the running plugin process.

## v1.2.4 (test build d) — 2026-12-08

- On device, 1.2.3-c still showed a selection box on the scribble: the
  just-drawn stroke wasn't matched in `getElements`, so the direct delete
  was skipped and the lasso fallback ran. Matching is looser now (same
  sample count + near-identical box), and the PEN_UP payload's own
  `numInPage` is used if the stroke still isn't found. Test build shows a
  dialog explaining why whenever it falls back to the lasso.

## v1.2.3 (test build c) — 2026-12-08

- **No selection at all.** Hiding the lasso (1.2.2 a/b) made no visible
  difference, so erase now deletes the crossed strokes and the scribble
  directly by in-page index (`deletePageElements`) — no lasso is created.
  Side effect: only the strokes the scribble actually crosses are deleted,
  not everything inside their bounding box. Falls back to the lasso path if
  the direct delete fails. **Undo for this path still has to be checked on
  the device.**

## v1.2.2 (test builds a/b) — 2026-12-08

- **Selection no longer shown before the erase.** The lasso box is hidden
  right after it's created, and the extra "what got selected" read before the
  delete is gone, so the strokes just disappear. Two test builds: `-a` hides
  the box and the selected strokes (`setLassoBoxState(3)`), `-b` hides only
  the box (`setLassoBoxState(1)`). Keep whichever erases correctly and looks
  better.

## v1.2.1 — 2026-12-08

- **Faster erase, no "Working…" popup.** The busy overlay is gone (it cost two
  extra e-ink refreshes and delayed the erase). Stroke points on the page are
  now read all at once instead of one stroke at a time, the page size is read
  alongside the elements, and the FILE:READ check is skipped once "Always
  allow" was granted. Needs on-device timing (`getElementsMs` / `pointsMs` in
  the debug log).

## v1.2.0 — 2026-08-31

- **Updated for the new Supernote plugin permission system** (firmware
  Chauvet 3.29.43 / 2.26.40 and later). The first time you scribble to
  erase, you'll be asked to allow Scribble to read the page — this is
  needed to find the strokes to erase. Allow it once ("Always allow") and
  you won't be asked again. If you decline, that erase won't happen and
  Scribble will tell you where to grant the permission if you change your
  mind.
- **No speed improvement in this release.** A few of you asked whether the
  new SDK APIs in this firmware could speed up erasing large areas — they
  can't. The slow part is reading and scanning the page, not the delete
  itself, and this SDK release doesn't touch that. Large-area erase speed
  is still on the list, just not solved here.

## v1.1.3 — 2026-07-12

- **Erase no longer cancels.** The over-selection guard is removed: a scribble
  always deletes everything it selects, however much that is. Previously, a
  large selection triggered a "cancelled" message — but the plugin still
  deleted the scribble mark (and anything else fully under it), so content
  visibly disappeared despite the message saying it wouldn't. If an erase
  ever takes more than you wanted, use Undo.

## v1.1.2 — 2026-06-23

- **New plugin icon** — a cleaner scribble mark (transparent background) in place
  of the placeholder.

## v1.1.1 — 2026-06-19

- **Erase now works on dense pages.** The over-selection guard was too eager — a
  multi-stroke word reads as "collateral" because a scribble only geometrically
  crosses some of its strokes — so a normal erase on a crowded page could cancel
  and delete nothing. Relaxed the guard so ordinary erases go through; it still
  cancels a genuinely run-away scribble.
- **Cancelled erases no longer leave the scribble behind.** If an erase does
  cancel, the scribble mark itself is removed, so the page isn't left scrawled.
- **Cancel / landscape notices are now visible.** These messages were silently
  dropped before (the dialog wasn't wired up correctly in the host).
- **Fewer missed strokes on higher-resolution devices.** Padded the selection so
  the scribble and edge strokes aren't dropped by a tighter lasso (e.g. on the
  Manta / A5X2), which previously erased the text but left the scribble.

  *Known issue:* on some devices/firmware the host reports the delete as
  successful but doesn't actually persist it (strokes flash out then return).
  This is a device-side bug we've reported to Ratta; erase works on A5X, Nomad,
  and others. See `BACKLOG.md`.

## v1.1.0 — 2026-06-17

- **Reliable scribble detection — no more cursive false positives.** Detection
  now keys on *direction consistency*: a scribble is a single back-and-forth
  zig-zag (segments along one axis), while handwriting — including dense cursive —
  goes many directions. Calibrated on a corpus of real strokes (0 false positives,
  0 false negatives). It's instant (no page read while writing) and works at any
  angle. Only zig-zags are recognized — a single strikethrough or an X/cross is
  intentionally not treated as an erase.
- **Landscape: erase is skipped (not supported yet).** In landscape the device
  shows a split half-page and the host's lasso pipeline misbehaves there (it can
  hang), so a scribble in landscape shows a brief notice and does nothing instead
  of risking a freeze. Erase works in portrait. (Tracked for a future release.)

## v1.0.1 — 2026-06-15

- **Fewer false positives on cursive.** Retuned detection so cursive handwriting
  is much less likely to be read as a scribble, while keeping ordinary
  scribbles — one-directional or area-filling — reliably detected.

## v1.0.0 — 2026-06-15

- **Erase-by-scribble.** Draw a tight back-and-forth scribble over handwriting
  and the crossed strokes — plus the scribble itself — are deleted. No button, no
  lasso: it reacts to the drawing gesture (PEN_UP). The delete goes through the
  host lasso pipeline, so it is **undoable**. A guard cancels the erase (rather
  than mass-deleting) if it would take in far more than the strokes crossed.
  Detection is by reversal count (a stroke that oscillates ≥10 times), computed
  from the stroke's own points — normal handwriting doesn't trigger it.
- **User manual** in the README, with a demo GIF.

## v0.1.0 — 2026-06-15

- Initial cut of erase-by-scribble (superseded by 1.0.0).
