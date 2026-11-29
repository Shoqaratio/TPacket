/**
 * `.netactivity` archives: ZIP container around the engine's flat file map
 * (see packages/engine/src/activity/activity.ts and docs/FORMATS.md).
 */
import { packActivity, unpackActivity, type Activity } from '@tpacket/engine';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 32;

/** macOS/Windows clutter added when zipping by hand. */
const IGNORED = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/;

export function activityToZip(activity: Activity): Uint8Array<ArrayBuffer> {
  const files = packActivity(activity);
  const entries = Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)]));
  return zipSync(entries, { level: 6 }) as Uint8Array<ArrayBuffer>;
}

export function activityFromZip(data: Uint8Array): Activity {
  if (data.length > MAX_ARCHIVE_BYTES) throw new Error('Activity file too large');
  let count = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data, {
      filter: (f) => {
        if (f.name.endsWith('/') || IGNORED.test(f.name)) return false;
        // Sizes declared in the archive are checked before inflating (zip bombs)…
        if (++count > MAX_ENTRIES || f.originalSize > MAX_ENTRY_BYTES) throw new Error('Activity archive too large or has too many files');
        return true;
      },
    });
  } catch (e) {
    const msg = (e as Error).message;
    throw new Error(msg.startsWith('Activity') ? msg : 'Not a valid .netactivity archive');
  }
  const files: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(entries)) {
    // …and the real sizes after, since the declared ones can lie.
    if (bytes.length > MAX_ENTRY_BYTES) throw new Error('Activity archive too large or has too many files');
    files[path] = strFromU8(bytes);
  }
  return unpackActivity(files);
}
