// Host policy for "startup enhancement": a hidden warm helper exists only while an enabled, applied wallpaper and
// the enhancement switch are both present. This file decides that; the detached controller owns the process lifecycle.
import { normalizeSettings } from "../domain/settings.js";
import { currentFile, engineState } from "../routes/wallpaper.js";

/**
 * Whether the user currently has an applied wallpaper and both switches on. A stored filename that no longer exists,
 * or an engine mode with no resolved current wallpaper, does not count.
 * @param {any} api
 * @returns {Promise<boolean>}
 */
export async function startupEnhanceEligible(api) {
  const settings = normalizeSettings(await api.documents.settings.read());
  const wallpaper = settings.wallpaper;
  if (wallpaper.enabled !== true || wallpaper.startupEnhance !== true) return false;
  if (wallpaper.mode === "custom") return (await currentFile(api)) !== null;
  if (wallpaper.mode === "engine") return (await engineState(api, wallpaper)).current !== null;
  return false;
}

/**
 * Reconcile the helper with the current settings. Calls made while a reconciliation is running are coalesced into
 * one more pass, so a quick off→on toggle cannot let an older read win.
 * @param {any} api
 */
export function createStartupEnhance(api, options = {}) {
  const log = options.log ?? (() => {});
  let disposed = false;
  let dirty = false;
  /** @type {Promise<void> | null} */
  let running = null;

  async function reconcile() {
    if (api.migration) return;
    const eligible = await startupEnhanceEligible(api);
    if (disposed || api.migration) return;
    if (!eligible) {
      // Never construct the controller just to discover there is nothing to warm.
      if (api.detachedOpen || api.detachedPending === true) api.detached.retain(false);
      return;
    }
    const component = await api.component.status();
    if (disposed || api.migration) return;
    if (component.phase !== "ready") {
      if (api.detachedOpen || api.detachedPending === true) api.detached.retain(false);
      return;
    }
    await api.detached.prewarm();
  }

  return {
    /** Queue a policy check; resolves when the queue is idle. Errors are logged, never thrown at settings writers. */
    sync() {
      if (disposed) return Promise.resolve();
      dirty = true;
      if (!running) {
        running = (async () => {
          while (dirty && !disposed) {
            dirty = false;
            try {
              await reconcile();
            } catch (error) {
              log("warn", `startup enhancement: ${error?.message ?? error}`);
            }
          }
          running = null;
        })();
      }
      return running;
    },
    dispose() {
      disposed = true;
      dirty = false;
    },
  };
}
