// The bell in the topbar and the inbox page are separate components with their own copies of the data. When one
// changes it (a notification read, all marked read), it tells the other through a browser event, so the unread
// badge and the list never disagree. No shared store: this is the only thing they have in common.
const EVENT = "hrms:notifications-changed";

export function announceNotificationsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

/** Calls `listener` whenever any component announces a change. Returns the unsubscribe function. */
export function onNotificationsChanged(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
