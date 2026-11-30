// Uses the base Playwright test: lib/fixtures auto-launches a browser, and this
// test only needs the request fixture.
import { test, expect } from "@playwright/test";
import { uniqueSuffix } from "../lib/unique-id";
import {
  EMPIRICAL_BOT_USER_ID,
  getSlackWorldThreadReplies,
  postSlackWorldMessage,
} from "../pages/slack-world";
import { isPreviewEnvironment } from "../pages/urls";

test.skip(
  () => !isPreviewEnvironment(),
  "The emulated Slack world (makeworlds.dev) is connected to preview only",
);

// No app session needed: the world API authenticates with WORLDS_API_KEY.
test.use({ storageState: { cookies: [], origins: [] } });

test("Empirical Slack bot replies in thread when mentioned", async ({
  request,
}) => {
  test.setTimeout(4 * 60_000);

  const mentionTs = await postSlackWorldMessage(
    request,
    `<@${EMPIRICAL_BOT_USER_ID}> [lorem-ipsum] Reply with exactly: pong-${uniqueSuffix()}. Do not change anything.`,
  );

  await expect
    .poll(
      async () => {
        const messages = await getSlackWorldThreadReplies(request, mentionTs);
        return messages.some(
          (message) =>
            message.thread_ts === mentionTs &&
            message.user === EMPIRICAL_BOT_USER_ID,
        );
      },
      {
        message: `Bot ${EMPIRICAL_BOT_USER_ID} should reply in thread ${mentionTs}`,
        timeout: 3 * 60_000,
        intervals: [5_000],
      },
    )
    .toBe(true);
});
