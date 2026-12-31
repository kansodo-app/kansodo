export const connectionError = 'We couldn’t reach Kansodo. Check your connection.';
export const requestError = 'We couldn’t complete your request.';

export function temporaryRefreshFailure(error: unknown) {
  // Fetch rejects offline requests with TypeError and malformed JSON with
  // SyntaxError. Neither confirms session expiry. Keycloak attaches HTTP errors.
  const response = error instanceof Error && 'response' in error ? error.response : null;
  return (
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    (response instanceof Response && (response.status === 429 || response.status >= 500))
  );
}

export class NotFoundError extends Error {}
export class ReauthenticationRequired extends Error {}
export class ConflictError extends Error {}

export class SessionExpiredError extends Error {
  constructor() {
    super('Your session has expired. Please sign in again.');
  }
}

// Keep specific server guidance, such as validation errors and quota limits.
export function actionError(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || !error.message || error.message === requestError) {
    return fallback;
  }
  return error.message;
}

export function loadErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message === connectionError) {
    return fallback + ' Check your connection and try again.';
  }
  return actionError(error, fallback);
}
