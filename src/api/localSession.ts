import type { AuthSource } from './client';

/** The local edition has no sign-in. The API ignores this value; the client and the voice protocol only need one to send. */
export const LOCAL_TOKEN = 'local-single-user-session';

export const authSource: AuthSource = {
  getAccessToken: async () => LOCAL_TOKEN,
  refresh: async () => LOCAL_TOKEN,
  onUnauthorized: () => undefined,
};
