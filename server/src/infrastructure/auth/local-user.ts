import type { Pool } from '../database/pool.ts';
import { ensureUser } from '../../modules/identity/users.ts';
import type { Authenticator, TokenAuthenticator } from './authenticator.ts';

/**
 * The local edition has no accounts and no sign-in: every request is the one person at this computer. That is only safe because the API
 * listens on this machine alone (main.ts refuses any other address) and refuses requests that name another host or come from a web page
 * it does not know (app.ts).
 */
export const LOCAL_SUBJECT = 'local-user';

export function createLocalTokenAuthenticator(pool: Pool): TokenAuthenticator {
  return async () => {
    const user = await ensureUser(pool, { subject: LOCAL_SUBJECT, email: null, displayName: 'You' });
    return { userId: user.id, email: user.email, displayName: user.displayName };
  };
}

export function createLocalAuthenticator(pool: Pool): Authenticator {
  const authenticate = createLocalTokenAuthenticator(pool);
  return async () => authenticate('');
}
