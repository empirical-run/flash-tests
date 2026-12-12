import { randomUUID } from "node:crypto";
import { EmailClient } from "@empiricalrun/playwright-utils";
import {
  getProjectOrgId,
  loginAsInviter,
  removeOwnedOrgMember,
  signUpDomainMember,
} from "../../pages/team";
import { getDashboardBaseUrl } from "../../pages/urls";
import { test as base, expect } from "./index";

type OrgMembersFixture = {
  /**
   * Signs up `count` fresh `team-search-<uuid>@empiricalrun.email` users in
   * parallel. The Lorem Ipsum org auto-joins that email domain, so each one
   * becomes a member this test owns. Teardown removes exactly these emails.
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
      orgId = await getProjectOrgId(inviterPage);
      const memberOrgId = orgId;

      const clients = Array.from(
        { length: count },
        () =>
          new EmailClient({
            provider: "inbox",
            emailId: `team-search-${randomUUID()}`,
          }),
      );
      // Track before signing up, so a partial failure still gets cleaned up.
      owned.push(...clients.map((client) => client.getAddress()));
      await Promise.all(
        clients.map(async (client) => {
          const { page } = await customContextPageProvider(contextOptions);
          await signUpDomainMember(page, client, memberOrgId);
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
      await removeOwnedOrgMember(cleanupPage, orgId, email);
    }
  },
});

export { expect };
