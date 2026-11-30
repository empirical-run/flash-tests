import { test, expect } from "../lib/fixtures";
import { uniqueSuffix } from "../lib/unique-id";
import {
  EMPIRICAL_BOT_USER_ID,
  SlackBotMessage,
  getSessionLinkFromReply,
  getSlackWorldThreadReplies,
  postSlackWorldMessage,
} from "../pages/slack-world";
import { isPreviewEnvironment, toDashboardUrl } from "../pages/urls";

test.skip(
  () => !isPreviewEnvironment(),
  "The emulated Slack world (makeworlds.dev) is connected to preview only",
);

test("Empirical Slack bot replies in thread when mentioned", async ({
  page,
  request,
  trackCurrentSession,
}) => {
  test.setTimeout(4 * 60_000);

  const instruction = `Reply with exactly: pong-${uniqueSuffix()}.`;
  const mentionTs = await postSlackWorldMessage(
    request,
    `<@${EMPIRICAL_BOT_USER_ID}> [lorem-ipsum] ${instruction} Do not change anything.`,
  );

  let botReply: SlackBotMessage | undefined;
  await expect
    .poll(
      async () => {
        const messages = await getSlackWorldThreadReplies(request, mentionTs);
        botReply = messages.find(
          (message) =>
            message.thread_ts === mentionTs &&
            message.user === EMPIRICAL_BOT_USER_ID,
        );
        return botReply !== undefined;
      },
      {
        message: `Bot ${EMPIRICAL_BOT_USER_ID} should reply in thread ${mentionTs}`,
        timeout: 3 * 60_000,
        intervals: [5_000],
      },
    )
    .toBe(true);

  // The reply links to its session. The link's host is whichever preview last
  // deployed the API, so open the same path on the dashboard under test.
  const sessionLink = getSessionLinkFromReply(botReply!);
  await page.goto(toDashboardUrl(sessionLink.url));
  await expect(page).toHaveURL(
    new RegExp(`/sessions/${sessionLink.sessionId}(?:[/?#]|$)`),
  );
  trackCurrentSession(page);
  // The session shows alice's Slack message as the first user message.
  const userMessages = page.locator('[data-slot="message"][data-align="end"]');
  await expect(userMessages.first()).toContainText("Mentioned in Slack");
  await expect(userMessages.first()).toContainText(instruction);
});
