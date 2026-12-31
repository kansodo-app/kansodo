import type { PersonalToken } from '../../shared/api';
import { keycloak } from '../../shared/auth';

const storageKey = 'kansodo.tokenDraft';
// Keycloak JS restores the application fragment only after the OIDC callback.
// A plain Back to Kansodo navigation returns without it. This is a UI hint only.
const callbackHash = '#token-verification';

export interface TokenDraft {
  type: 'create' | 'edit' | 'regenerate';
  tokenId?: string;
  name: string;
  permission: PersonalToken['permission'];
  ids: string[] | null;
  limitIP: boolean;
  addresses: string;
  period: string;
  custom: string;
}

// Only a display hint. The API enforces freshness against signed claims and its own clock.
export function remainingVerificationMs() {
  const time = keycloak.tokenParsed?.auth_time;
  if (typeof time !== 'number' || !Number.isSafeInteger(time)) return 0;
  const age = Date.now() - (time + (keycloak.timeSkew ?? 0)) * 1000;
  return age >= 0 ? Math.max(0, 300_000 - age) : 0;
}

export function clearTokenDraft() {
  if (location.hash === callbackHash)
    history.replaceState(history.state, '', location.pathname + location.search);
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    // Storage is optional for ordinary account access.
  }
}

export async function verifyTokenAction(draft: TokenDraft) {
  if (!keycloak.subject) throw new Error('Please sign in again.');
  try {
    sessionStorage.setItem(
      storageKey,
      JSON.stringify({ subject: keycloak.subject, saved: Date.now(), draft }),
    );
  } catch {
    throw new Error('Allow session storage to keep your settings during verification.');
  }
  try {
    await keycloak.login({
      prompt: 'login',
      maxAge: 0,
      redirectUri: location.origin + '/account' + callbackHash,
    });
  } catch {
    clearTokenDraft();
    throw new Error("We couldn't start verification. Please try again.");
  }
}

// Restore editable fields only. Never store credentials or submit on return.
export function readTokenDraft(): (TokenDraft & { returned: boolean }) | undefined {
  try {
    const stored = sessionStorage.getItem(storageKey);
    if (!stored || !keycloak.subject) return;
    const { subject, saved, draft } = JSON.parse(stored);
    if (subject !== keycloak.subject || !Number.isFinite(saved) || Date.now() - saved > 900_000)
      return;
    if (
      (draft.type === 'create' ||
        (['edit', 'regenerate'].includes(draft.type) && typeof draft.tokenId === 'string')) &&
      typeof draft.name === 'string' &&
      ['read', 'write', 'full'].includes(draft.permission) &&
      (draft.ids === null ||
        (Array.isArray(draft.ids) && draft.ids.every((id: unknown) => typeof id === 'string'))) &&
      typeof draft.limitIP === 'boolean' &&
      typeof draft.addresses === 'string' &&
      ['7', '30', '90', '365', 'custom', 'never'].includes(draft.period) &&
      typeof draft.custom === 'string'
    )
      return { ...draft, returned: location.hash === callbackHash };
  } catch {
    // Discard corrupt or unavailable tab state.
  }
}
