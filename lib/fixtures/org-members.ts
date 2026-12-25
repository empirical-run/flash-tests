import {
  cleanupInvitedTeamMember,
  createInviteeInbox,
  getProjectOrgId,
  inviteTeamMember,
  loginAsInviter,
  openTeamSettings,
  signUpInvitedMember,
} from "../../pages/team";
import { getDashboardBaseUrl } from "../../pages/urls";
import { test as base, expect } from "./index";

type OrgMembersFixture = {
  /**
   * Invites `count` fresh `org-invite-<uuid>+noautojoin@empiricalrun.email`
   * users into the Lorem Ipsum org, then signs them up in parallel, so each
   * one becomes a member this test owns. Teardown revokes/removes exactly
   * these emails.
   */
  seedOrgMembers: (count: number) => Promise<string[]>;
};

export const test = base.extend<OrgMembersFixture>({
  seedOrgMembers: async ({ customContextPageProvider }, use) => {
    const owned: string[] = [];
    let orgId: number | undefined;
    const contextOptions = {
      storageState: undefined,
      baseURL: getDashboardBaseUrl(),
    };

    await use(async (count) => {
      const { page: inviterPage } =
        await customContextPageProvider(contextOptions);
      await loginAsInviter(inviterPage);
      const org = await openTeamSettings(inviterPage);
      expect(org.id).toBe(await getProjectOrgId(inviterPage));
      orgId = org.id;
      const memberOrgId = org.id;

      const clients = Array.from({ length: count }, () => createInviteeInbox());
      // Track before inviting, so a partial failure still gets cleaned up.
      owned.push(...clients.map((client) => client.getAddress()));
      for (const client of clients) {
        await inviteTeamMember(inviterPage, client.getAddress());
      }
      await Promise.all(
        clients.map(async (client) => {
          const { page } = await customContextPageProvider(contextOptions);
          await signUpInvitedMember(page, client, memberOrgId);
        }),
      );
      return clients.map((client) => client.getAddress());
    });

    // Nothing to remove if the test never called seedOrgMembers.
    if (orgId === undefined || owned.length === 0) return;
    const { page: cleanupPage } =
      await customContextPageProvider(contextOptions);
    await loginAsInviter(cleanupPage);
    for (const email of owned) {
      await cleanupInvitedTeamMember(cleanupPage, orgId, email);
    }
  },
});

export { expect };
