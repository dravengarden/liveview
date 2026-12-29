import { type Context, Effect } from "effect";
import type { UserLibraryClient } from "@/userLibrary.ts";
import { OrganizationRejected, type UserOrganization } from "./library.service.ts";

const attempt = (request: () => Promise<void>): Effect.Effect<void, OrganizationRejected> =>
  Effect.tryPromise({
    try: request,
    catch: (cause) =>
      new OrganizationRejected({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });

/** The folders of `client`, as the library feature sees them. */
export const userOrganization = (
  client: UserLibraryClient,
): Context.Service.Shape<typeof UserOrganization> => ({
  library: client.library,
  canUndo: client.canUndo,
  change: (operations) => attempt(() => client.change(operations)),
  undo: attempt(client.undo),
});
