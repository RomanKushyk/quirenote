/** RE-AUTHENTICATION'S WINDOW, the API's and the relay's too: five minutes from the sign-in
 *  (*Auth model*). */
export const WINDOW_S = 300;

/** Whether a sign-in at `authTime`, in seconds, is still inside it. */
export const insideWindow = (authTime: number | undefined): boolean =>
  authTime !== undefined && Date.now() / 1000 - authTime < WINDOW_S;
