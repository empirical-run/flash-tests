import { test, expect } from "../../lib/fixtures/org-invite";
import { EmailClient } from "@empiricalrun/playwright-utils";
import { getDashboardBaseUrl } from "../../pages/urls";
import { clickPasswordLoginButton } from "../../pages/login";
import { expectSessionCreationViewReady } from "../../pages/session-creation-view";
import {
  confirmSignupFromEmail,
  submitPasswordSignup,
} from "../../pages/signup";
import {
  inviteTeamMember,
  loginAsInviter,
  openTeamSettings,
} from "../../pages/team";

const signupPassword = "TestPassword123!";

test.describe("Signup with Password", () => {
  test("signs up with a password, confirms email, and can log in", async ({
    page,
    customContextPageProvider,
    invitationFixture,
  }) => {
    // The new user joins the Lorem Ipsum org through an invite: the app treats
    // empiricalrun.email as a public email provider, so there is no domain
    // auto-join. Without an org, signup lands on onboarding instead.
    const { client, email: signupEmail } = invitationFixture;
    await loginAsInviter(page);
    const org = await openTeamSettings(page);
    invitationFixture.orgId = org.id;
    await inviteTeamMember(page, signupEmail);

    // Sign up directly on the /signup page with email + password, in a
    // separate context with no inherited cookies (custom contexts do not
    // inherit baseURL, so use absolute URLs).
    const baseUrl = getDashboardBaseUrl();
    const { page: signupPage, context: signupContext } =
      await customContextPageProvider({ storageState: undefined });
    await signupPage.goto(`${baseUrl}/signup`);
    // Submits the form and asserts the app asks to confirm via the emailed link
    const submittedAt = await submitPasswordSignup(
      signupPage,
      signupEmail,
      signupPassword,
    );

    // Confirm the sign-up from the email and assert the new user is signed in
    await confirmSignupFromEmail(signupPage, client, signupEmail, submittedAt);
    // The shared Sessions landing is ready for the new user to start a session.
    await expectSessionCreationViewReady(signupPage);

    // Open profile settings and assert the confirmed email is not flagged as
    // unverified. The profile only shows a "Not verified" badge for unconfirmed
    // emails; a verified email has no badge.
    await signupPage
      .getByRole("button", { name: signupEmail, exact: true })
      .click();
    await signupPage.getByRole("menuitem", { name: "Settings" }).click();
    await expect(signupPage).toHaveURL(/\/sessions#settings\/profile$/);
    const settingsDialog = signupPage.getByRole("dialog", { name: "Settings" });
    await expect(
      settingsDialog.getByRole("heading", { name: "Profile", exact: true }),
    ).toBeVisible();
    // Wait for the profile details to render before the negative assertion
    await expect(
      settingsDialog.getByText(signupEmail, { exact: true }),
    ).toBeVisible();
    await expect(settingsDialog.getByText("Sign-in method")).toBeVisible();
    await expect(settingsDialog.getByText(/not verified/i)).not.toBeVisible();

    // Sign out (clear the session) and verify the password set during sign-up works
    await signupContext.clearCookies();
    await signupPage.goto(`${baseUrl}/login`);
    await signupPage.getByRole("textbox", { name: /email/i }).fill(signupEmail);
    await signupPage.getByRole("button", { name: "Continue" }).click();
    await signupPage
      .getByRole("textbox", { name: "Password" })
      .fill(signupPassword);
    await clickPasswordLoginButton(signupPage);
    await expect(
      signupPage.getByRole("button", { name: signupEmail, exact: true }),
    ).toBeVisible({ timeout: 15000 });
  });

  test("cannot log in before confirming the email", async ({ page }) => {
    // Create a new account but do NOT confirm the email
    const client = new EmailClient({ provider: "inbox" });
    const signupEmail = client.getAddress();

    await page.goto("/signup");
    await page.getByRole("textbox", { name: "Email" }).fill(signupEmail);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("textbox", { name: "Password" }).fill(signupPassword);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(
      page.getByText(
        `We sent a confirmation link to ${signupEmail}. Click the link in the email to finish creating your account.`,
      ),
    ).toBeVisible();

    // Attempt to log in with the correct password before confirming the email
    await page.goto("/login");
    await page.getByRole("textbox", { name: /email/i }).fill(signupEmail);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("textbox", { name: "Password" }).fill(signupPassword);
    await clickPasswordLoginButton(page);

    // Login is blocked with an "email not confirmed" message
    await expect(
      page.getByText(
        "Your email is not confirmed yet. Check your inbox for the confirmation link, or resend it below.",
      ),
    ).toBeVisible();

    // A resend affordance is offered so the user can request another link
    await expect(
      page.getByRole("button", { name: "Resend confirmation email" }),
    ).toBeVisible();
  });
});
