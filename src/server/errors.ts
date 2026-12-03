/**
 * errors.ts: the messages that may reach the screen. Anything else that is thrown
 * on the server is replaced with a fixed sentence (see bff.ts), because an
 * unexpected error can contain part of a reply from the API.
 */

/** A request this app stops itself, with a message for the screen. */
export class RefusedError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "RefusedError";
    this.status = status;
  }
}

/** The API answered with success, but not with the reply this app expects. */
export function unreadableReply(): RefusedError {
  return new RefusedError(
    502,
    "The KYC API sent a reply that this app could not read. If you were making a change, check whether it was made before you try again.",
  );
}
