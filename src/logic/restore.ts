/**
 * Plugin-side "undo" for the direct (selection-free) erase.
 *
 * deletePageElements is not recorded on the host's undo stack (confirmed on
 * device), so the erase keeps the deleted Element objects — still alive in the
 * native element cache, since getElements put them there — and a toolbar
 * button re-inserts them with insertPageElements. Only the last erase is kept.
 * The scribble itself is not restored: putting the text back is the point.
 *
 * @format
 */

import { PluginCommAPI } from 'sn-plugin-lib';
import { dlog, LOG } from '../constants';
import { acquireBusy, releaseBusy } from './busy';
import { notify } from './notify';

interface LastErase {
  filePath: string;
  page: number;
  elements: any[];
}

let last: LastErase | null = null;

function recycleAll(els: any[]): void {
  for (const e of els) {
    try { e?.recycle?.(); } catch { /* ignore */ }
  }
}

/** Remember the strokes a direct erase just deleted (replaces the previous one). */
export function rememberErase(filePath: string, page: number, elements: any[]): void {
  if (last) recycleAll(last.elements);
  last = elements.length ? { filePath, page, elements } : null;
}

/** Toolbar button handler: put the last directly-erased strokes back. */
export async function restoreLastErase(): Promise<void> {
  if (!last) {
    await notify('Nothing to restore.');
    return;
  }
  if (!acquireBusy()) return;
  try {
    const pathRes: any = await PluginCommAPI.getCurrentFilePath();
    const current = pathRes?.success ? pathRes.result : null;
    if (current !== last.filePath) {
      await notify('The last erase was in another note. Open that note to restore it.');
      return;
    }
    const byLayer = new Map<number, any[]>();
    for (const e of last.elements) {
      const layer = Number.isInteger(e?.layerNum) ? e.layerNum : 0;
      byLayer.set(layer, [...(byLayer.get(layer) ?? []), e]);
    }
    for (const [layer, els] of byLayer) {
      const res: any = await (PluginCommAPI as any).insertPageElements(els, last.page, layer);
      if (!res?.success || res.result === false) {
        dlog(`${LOG} restore: insertPageElements failed layer=${layer} ${JSON.stringify(res)}`);
        await notify(`Couldn't restore the erased strokes (${res?.error?.message ?? 'unknown error'}).`);
        return;
      }
    }
    dlog(`${LOG} restore: reinserted ${last.elements.length} on page ${last.page}`);
    rememberErase('', 0, []);
  } catch (e) {
    console.error(`${LOG} restoreLastErase failed:`, e);
  } finally {
    releaseBusy();
  }
}
