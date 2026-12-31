import Keycloak from 'keycloak-js';
import { temporaryRefreshFailure } from './errors';

export const keycloak = new Keycloak({
  url: new URL(import.meta.env.KANSODO_AUTH_URL, window.location.origin).href,
  realm: 'kansodo',
  clientId: import.meta.env.KANSODO_WEB_CLIENT_ID,
});

const redirectUri = `${window.location.origin}${['/account', '/analytics'].includes(window.location.pathname) ? window.location.pathname : '/'}`;

export const signIn = () => keycloak.login({ redirectUri });
export const register = () => keycloak.register({ redirectUri });
export const signOut = () => keycloak.logout({ redirectUri: `${window.location.origin}/` });

function reminderDestination(location: Location | URL) {
  const params = new URLSearchParams(location.search);

  const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const task = params.get('task');
  if (location.pathname === '/' && task && id.test(task)) {
    const snooze = params.get('snooze');
    const complete = params.get('complete');
    if (snooze && complete) return null;
    const action = snooze || complete;
    if (action && !id.test(action)) return null;
    return '/?task=' + task + (action ? (snooze ? '&snooze=' : '&complete=') + action : '');
  } else if (location.pathname === '/account' && params.get('section') === 'reminders') {
    return '/account?section=reminders';
  }
  return null;
}

export async function initializeAuth() {
  // OIDC redirects must use the registered path without reminder parameters.
  const key = 'kansodo.reminderLink';
  const destination = reminderDestination(location);
  try {
    if (destination) sessionStorage.setItem(key, destination);
  } catch {
    // A browser may block session storage. Keep normal sign-in available.
  }
  // Keycloak schedules expiry only if the handler exists when it installs the token.
  keycloak.onTokenExpired = async () => {
    try {
      await keycloak.updateToken(30);
    } catch (error) {
      if (!temporaryRefreshFailure(error)) await keycloak.clearToken();
    }
  };
  const initialization = keycloak.init({
    onLoad: 'check-sso',
    pkceMethod: 'S256',
    checkLoginIframe: false,
    redirectUri,
  });
  // The SDK bounds its iframe check but can still stall exchanging the login code.
  let timer: number | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error('Sign-in timed out.')), 15_000);
  });
  try {
    const signedIn = await Promise.race([initialization, deadline]);
    if (signedIn) {
      try {
        const stored = sessionStorage.getItem(key);
        sessionStorage.removeItem(key);
        if (stored) {
          const path = reminderDestination(new URL(stored, location.origin));
          if (path) history.replaceState(history.state, '', path);
        }
      } catch {
        // Without storage we can still open a link in an authenticated tab.
      }
    }
    return signedIn;
  } finally {
    window.clearTimeout(timer);
  }
}
