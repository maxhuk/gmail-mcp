/** An error whose message is safe and useful to show to the MCP client as-is. */
export class UserFacingError extends Error {
  override readonly name = 'UserFacingError';
}

interface GoogleApiErrorShape {
  response?: { status?: number; data?: { error?: unknown; error_description?: unknown } };
  message?: unknown;
}

/** Turns any thrown value into a short, actionable message. */
export function describeError(error: unknown): string {
  if (error instanceof UserFacingError) return error.message;

  const shape = (typeof error === 'object' && error !== null ? error : {}) as GoogleApiErrorShape;
  const data = shape.response?.data;

  if (data?.error === 'invalid_grant') {
    return 'The saved sign-in for this account was revoked or expired. Run `npm run login` again for it.';
  }

  const status = shape.response?.status;
  const message = typeof shape.message === 'string' ? shape.message : String(error);
  return status === undefined ? message : `Gmail API error ${status}: ${message}`;
}
