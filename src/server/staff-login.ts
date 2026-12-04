/**
 * staff-login.ts: connect your own staff login here. This is the only place.
 *
 * The routes in src/app/api can approve a step and close a case, and anyone who
 * can open this app can call them. Your login page does not protect them: the
 * routes have to ask who is calling. They ask this function.
 *
 * Replace `null` with a function that reads your own session from the request,
 * checks it on the server, and returns the member of staff, or null when nobody
 * from your staff is signed in. It must not accept an applicant's login. For example:
 *
 *   export const staffLogin: StaffLogin | null = async (request) => {
 *     const user = await yourSession.verify(request.headers.get("cookie"));
 *     return user?.roles.includes("onboarding-reviewer") ? { id: user.id } : null;
 *   };
 *
 * While this is null, the review works against the sandbox only, where the cases
 * are test data. With any other API address every staff route refuses. Once you
 * set it, it is asked everywhere, including in the sandbox.
 */

export interface StaffMember {
  /** Who this is, in your own system. Without it, nobody counts as signed in. */
  id: string;
}

export type StaffLogin = (request: Request) => Promise<StaffMember | null>;

export const staffLogin: StaffLogin | null = null;
