import { EmailClient } from "@empiricalrun/playwright-utils";
import { cleanupInvitedTeamMember, createInviteeInbox } from "../../pages/team";
import { test as base, expect } from "./index";

export type InvitationFixture = {
  client: EmailClient;
  email: string;
  /** Set once the inviter's org is known, so teardown removes the invitee. */
  orgId?: number;
};

/**
 * A fresh `org-invite-<uuid>+noautojoin@empiricalrun.email` inbox. The invitee
 * can only reach the org via the invite. Teardown uses the inviter's `page`
 * session to revoke/remove it.
 */
export const test = base.extend<{ invitationFixture: InvitationFixture }>({
  invitationFixture: async ({ page }, use) => {
    const client = createInviteeInbox();
    const invitation: InvitationFixture = {
      client,
      email: client.getAddress(),
    };
    await use(invitation);
    if (invitation.orgId !== undefined) {
      await cleanupInvitedTeamMember(page, invitation.orgId, invitation.email);
    }
  },
});

export { expect };
