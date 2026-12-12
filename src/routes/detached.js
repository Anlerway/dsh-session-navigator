// routes group detached (1 route)

export const detachedRoutes = {

  /** Close the detached window: `closed` says no window is running now (also true for one that is already gone), `wasOpen` says something was actually closed. */
  "POST /detached/close": async (api) => {
    const wasOpen = api.detached.running === true;
    return { closed: await api.detached.close(), wasOpen };
  },
};
