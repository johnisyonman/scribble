/**
 * The erase operation: the stroke has already been classified a scribble. Delete
 * the strokes it crosses (plus itself) via the lasso pipeline — the only undoable
 * delete path.
 *
 * Sequence: read the page → find crossed strokes (bbox prefilter → polyline
 * intersection, excluding the just-drawn stroke) → lasso the union bounding box
 * (screen coords) → deleteLassoElements → release the lasso. The page read
 * happens only here (on a confirmed scribble), never during normal writing.
 *
 * @format
 */

import { PluginCommAPI, PluginFileAPI, PluginManager } from 'sn-plugin-lib';
import { DIAG, dlog, DIRECT_DELETE, LASSO_HIDE_STATE, LASSO_PAD_PX, LOG, PERM_FILE_READ } from '../constants';
import { acquireBusy, releaseBusy } from './busy';
import { notify } from './notify';
import {
  Bbox,
  bboxesOverlap,
  bboxOf,
  diagonalOf,
  emrBboxToAndroidRect,
  emrBboxToScreenRect,
  padRect,
  polylinesCross,
  Pt,
  readStrokePoints,
  Rect,
  unionBbox,
} from '../utils/geometry';

const TYPE_STROKE = 0;

// FILE:READ, once granted, is remembered for the life of the plugin process so
// every erase doesn't pay a hasPermission bridge round-trip. Cleared if a page
// read fails (the user may have revoked it in Settings), so the next erase
// re-checks and re-prompts.
let readGrantedCache = false;

/** Two bounding boxes are the same stroke read back (all corners within eps). */
function sameBbox(a: Bbox, b: Bbox, eps = 3): boolean {
  return (
    Math.abs(a.minX - b.minX) < eps &&
    Math.abs(a.minY - b.minY) < eps &&
    Math.abs(a.maxX - b.maxX) < eps &&
    Math.abs(a.maxY - b.maxY) < eps
  );
}

/**
 * Deletes elements by (numInPage, layerNum) through PluginCommAPI
 * .deletePageElements, one call per layer. Returns '' if every call
 * succeeded, otherwise a short reason (for the diagnostic message).
 */
async function deleteByIndex(
  targets: { num: number; layer: number }[],
  page: number,
): Promise<string> {
  const byLayer = new Map<number, number[]>();
  for (const t of targets) {
    if (!Number.isInteger(t.num) || t.num < 1) return `bad num ${t.num}`;
    const layer = Number.isInteger(t.layer) ? t.layer : 0;
    byLayer.set(layer, [...(byLayer.get(layer) ?? []), t.num]);
  }
  try {
    for (const [layer, nums] of byLayer) {
      const res: any = await (PluginCommAPI as any).deletePageElements(nums, page, layer);
      if (!res?.success || res.result === false) {
        const why = `layer=${layer} nums=${nums.join(',')} res=${JSON.stringify(res)}`;
        dlog(`${LOG} erase: deletePageElements failed ${why}`);
        return why;
      }
    }
    return '';
  } catch (e) {
    dlog(`${LOG} erase: deletePageElements threw: ${e}`);
    return `threw ${e}`;
  }
}

export async function eraseByScribble(
  scribbleEl: any,
  scribblePts: Pt[],
  filePath: string,
  page: number,
): Promise<void> {
  // Shared single-flight guard: a second scribble while one erase is in flight
  // would interleave lasso state and writes. Whoever holds it runs; others back off.
  if (!acquireBusy()) {
    dlog(`${LOG} erase: busy — ignoring`);
    return;
  }
  let lassoOpen = false;
  let pageEls: any[] = [];
  try {
    // No "Working…" overlay: showing/closing the plugin view costs two extra
    // full e-ink refreshes and delays the erase itself, for a message the user
    // doesn't need — the strokes disappearing is the feedback.
    const scribbleBox = bboxOf(scribblePts);
    if (!scribbleBox) {
      dlog(`${LOG} erase: scribble has no bbox`);
      return;
    }

    // Requested lazily, on the first actual erase, rather than upfront at
    // install/launch — matches the "just scribble" flow (SPEC.md), no setup
    // step before the feature is ever used. Despite deleting content, this
    // only needs FILE:READ: the delete itself goes through the Comm API
    // lasso pipeline below, not a direct PluginFileAPI write (see
    // PERM_FILE_READ's comment in constants.ts).
    let readGranted = readGrantedCache;
    if (!readGranted) {
      try {
        const hasRes = await PluginManager.hasPermission(PERM_FILE_READ);
        readGranted = hasRes === 1;
        readGrantedCache = readGranted;
        if (!readGranted) {
          const reqRes = await PluginManager.requestPermission(
            PERM_FILE_READ,
            'Scribble needs to read the page to find strokes to erase.',
          );
          readGranted = reqRes === 1 || reqRes === 2;
          // Only "Always allow" (1) is remembered; "This time only" (2) re-asks.
          readGrantedCache = reqRes === 1;
        }
      } catch (e) {
        dlog(`${LOG} erase: FILE:READ permission check/request threw: ${e}`);
      }
    }
    if (!readGranted) {
      dlog(`${LOG} erase: FILE:READ not granted — aborting`);
      await notify(
        'Scribble needs permission to read the page to erase. Grant it in Settings → Apps → Plugins → Scribble → Permissions.',
      );
      return;
    }

    // Find the pre-existing strokes the candidate actually crosses. The page
    // size is independent of the element read, so fetch both at once.
    const t0 = Date.now();
    const [elsRes, psRes]: any[] = await Promise.all([
      PluginFileAPI.getElements(page, filePath),
      PluginFileAPI.getPageSize(filePath, page),
    ]);
    if (!elsRes?.success) {
      dlog(`${LOG} erase: getElements failed ${JSON.stringify(elsRes?.error)}`);
      readGrantedCache = false;
      return;
    }
    pageEls = elsRes.result ?? [];
    const tRead = Date.now();
    // Every stroke's points come from native in 2 bridge calls. Awaiting them
    // one stroke at a time made the scan cost (strokes × round-trip latency) —
    // the dominant erase cost on a full page. Issue them all at once instead.
    const strokes = pageEls.filter(e => e?.type === TYPE_STROKE);
    const allPts = await Promise.all(strokes.map(e => readStrokePoints(e)));
    const crossed: { uuid: string; box: Bbox; num: number; layer: number }[] = [];
    // The scribble's own entry in getElements, needed to delete it by index.
    let self: { num: number; layer: number } | null = null;
    strokes.forEach((e, i) => {
      const pts = allPts[i];
      const box = bboxOf(pts);
      if (!box || !bboxesOverlap(box, scribbleBox)) return; // cheap prefilter
      // Robust self-exclusion: the just-drawn stroke is ALSO in getElements,
      // often with a different uuid (uuid isn't consistent across SDK APIs), so
      // match it by uuid OR geometry — otherwise a self-intersecting cursive
      // word "crosses itself" and erases itself.
      const isSelf =
        e?.uuid === scribbleEl?.uuid ||
        sameBbox(box, scribbleBox) ||
        // Same sample count + near-identical box: the same stroke read back
        // with slightly different rounding.
        (pts.length === scribblePts.length &&
          sameBbox(box, scribbleBox, Math.max(3, 0.02 * diagonalOf(scribbleBox))));
      if (isSelf) {
        if (!self) self = { num: e.numInPage, layer: e.layerNum };
        return;
      }
      if (polylinesCross(scribblePts, pts)) {
        crossed.push({ uuid: e.uuid, box, num: e.numInPage, layer: e.layerNum });
      }
    });
    dlog(
      `${LOG} erase: pageElements=${pageEls.length} crossed=${crossed.length} ` +
        `getElementsMs=${tRead - t0} pointsMs=${Date.now() - tRead}`,
    );

    // Preferred: delete exactly the crossed strokes + the scribble by in-page
    // index. No lasso is created, so no selection box flashes on screen, and
    // nothing un-crossed inside the union box is taken along. Falls back to the
    // lasso pipeline if the scribble wasn't found or the call fails.
    // If the just-drawn stroke isn't in getElements yet, use the index the
    // PEN_UP payload carries for it.
    let selfSrc = self ? 'page' : 'none';
    if (!self && Number.isInteger(scribbleEl?.numInPage) && scribbleEl.numInPage >= 1) {
      self = { num: scribbleEl.numInPage, layer: scribbleEl.layerNum };
      selfSrc = 'penup';
    }
    let directErr = '';
    if (DIRECT_DELETE && self) {
      directErr = await deleteByIndex([self, ...crossed], page);
      if (!directErr) {
        dlog(`${LOG} erase: direct delete crossed=${crossed.length} self=${selfSrc} ok`);
        return;
      }
    }
    if (DIAG && DIRECT_DELETE) {
      await notify(
        `[Scribble test] fell back to lasso. self=${selfSrc} ` +
          `penupNum=${scribbleEl?.numInPage} penupLayer=${scribbleEl?.layerNum} ` +
          `pageEls=${pageEls.length} strokes=${strokes.length} crossed=${crossed.length} ` +
          `err=${directErr || 'no self'}`,
      );
    }

    // Lasso the union bbox of the crossed strokes plus the scribble itself.
    const region = unionBbox([scribbleBox, ...crossed.map(c => c.box)]);
    if (!region) return;
    const pageSize: any = psRes?.success ? psRes.result : null;
    if (!pageSize || typeof pageSize.width !== 'number' || typeof pageSize.height !== 'number') {
      dlog(`${LOG} erase: getPageSize failed (${JSON.stringify(psRes)})`);
      return;
    }
    // EMR→screen. PointUtils.emrPoint2Android scales by the pageSize-derived EMR
    // max, which is wrong when the device's true EMR range differs from it
    // (the element's maxX/maxY carries the real page max). Scale by maxX/maxY
    // when available; fall back to the library converter otherwise.
    const emrMaxX = typeof scribbleEl?.maxX === 'number' ? scribbleEl.maxX : 0;
    const emrMaxY = typeof scribbleEl?.maxY === 'number' ? scribbleEl.maxY : 0;
    // EMR bbox → padded integer screen rect. Padding outward keeps the scribble
    // (which defines the union box's edge) and other boundary strokes inside the
    // "fully inside" lasso — without it a tighter device lasso erases the text
    // but leaves the scribble.
    const toRect = (box: Bbox): Rect => {
      const raw =
        emrMaxX > 0 && emrMaxY > 0
          ? emrBboxToScreenRect(box, pageSize, emrMaxX, emrMaxY)
          : emrBboxToAndroidRect(box, pageSize);
      return padRect(raw, LASSO_PAD_PX, pageSize.width - 1, pageSize.height - 1);
    };

    const lr: any = await PluginCommAPI.lassoElements(toRect(region));
    if (!lr?.success) {
      dlog(`${LOG} erase: lassoElements failed ${JSON.stringify(lr?.error)}`);
      return;
    }
    // From here a lasso is open; the finally always releases it, so an abort or
    // an exception can't leave a dangling selection (which would silently
    // corrupt the host's element list across the next mutation).
    lassoOpen = true;

    // Hide the lasso box at once so the user doesn't see a selection appear
    // before the strokes vanish. The host draws the box as soon as
    // lassoElements returns and only allows setLassoBoxState on an existing
    // lasso, so this is as early as it can go. Failure here is cosmetic.
    try {
      await PluginCommAPI.setLassoBoxState(LASSO_HIDE_STATE);
    } catch (e) {
      dlog(`${LOG} erase: hide lasso failed: ${e}`);
    }

    // No getLassoElements round-trip before the delete: it only fed a log line
    // and an empty-selection check, and every bridge call here keeps the
    // selection on screen longer. The lasso always encloses at least the
    // scribble itself, so it is never empty here.
    const del: any = await PluginCommAPI.deleteLassoElements();
    dlog(`${LOG} erase: crossed=${crossed.length} success=${del?.success}`);
  } catch (err) {
    console.error(`${LOG} eraseByScribble failed:`, err);
  } finally {
    // Release the lasso on every path (success or exception) before any later
    // mutation can run.
    if (lassoOpen) {
      try { await PluginCommAPI.setLassoBoxState(2); } catch (e) { dlog(`${LOG} erase: setLassoBoxState failed: ${e}`); }
    }
    for (const e of pageEls) {
      try { e?.recycle?.(); } catch { /* ignore */ }
    }
    releaseBusy();
  }
}
