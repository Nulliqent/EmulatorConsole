/** A Call whose request went out and whose response has not come back (state C8). */
export type WaitingCall = { id: string; startedAt: string; method: string; path: string; operation?: string };

/**
 * The Calls still waiting for a response, newest first. The Gateway records a Call only when its response ends, so
 * the Console has none to show yet and this returns nothing. When the Gateway reports Calls in progress, this is
 * where they come in: the Calls page already draws them as "Waiting" strips above the list.
 */
export function useWaitingCalls(): WaitingCall[] {
  return [];
}
