import { APIRequestContext, expect } from "@playwright/test";

/**
 * On preview, Slack is an emulated workspace (a "world" on makeworlds.dev).
 * The world is replaced on every preview deployment of the app.
 */
export const SLACK_WORLD_HOST = "https://preview-slack.makeworlds.dev";
export const SLACK_WORLD_CHANNEL = "C0GENERAL001";
export const EMPIRICAL_BOT_USER_ID = "U0EMPIRICAL1";

export type SlackMessage = {
  ts: string;
  thread_ts?: string;
  user?: string;
  text?: string;
};

type SlackResponse = { ok: boolean; error?: string; [key: string]: unknown };

function getWorldsApiKey(): string {
  const apiKey = process.env.WORLDS_API_KEY;
  if (!apiKey) {
    throw new Error(
      "WORLDS_API_KEY is not set. It is a project env var on the preview environment.",
    );
  }
  return apiKey;
}

/** Calls a Slack Web API method in the world, acting as the given user. */
export async function slackWorldAct<T extends SlackResponse>(
  request: APIRequestContext,
  method: string,
  args: Record<string, unknown>,
  user = "alice",
): Promise<T> {
  const response = await request.post(`${SLACK_WORLD_HOST}/_worlds/slack/act`, {
    headers: { Authorization: `Bearer ${getWorldsApiKey()}` },
    data: { user, method, args },
  });
  expect(response.status(), `${method} HTTP status`).toBe(200);
  return (await response.json()) as T;
}

/** Posts a top-level message as alice and returns its ts. */
export async function postSlackWorldMessage(
  request: APIRequestContext,
  text: string,
): Promise<string> {
  const result = await slackWorldAct<SlackResponse & { ts: string }>(
    request,
    "chat.postMessage",
    { channel: SLACK_WORLD_CHANNEL, text },
  );
  expect(result.ok, `chat.postMessage error: ${result.error}`).toBe(true);
  return result.ts;
}

/** Returns the messages in the thread started by the given ts. */
export async function getSlackWorldThreadReplies(
  request: APIRequestContext,
  threadTs: string,
): Promise<SlackMessage[]> {
  const result = await slackWorldAct<
    SlackResponse & { messages?: SlackMessage[] }
  >(request, "conversations.replies", {
    channel: SLACK_WORLD_CHANNEL,
    ts: threadTs,
  });
  expect(result.ok, `conversations.replies error: ${result.error}`).toBe(true);
  return result.messages ?? [];
}

type SlackBlock = {
  type: string;
  text?: { text?: string };
  elements?: { type: string; text?: string }[];
};

export type SlackBotMessage = SlackMessage & { blocks?: SlackBlock[] };

/**
 * Returns the session link from a bot reply. The link is not in `text`: it is
 * the `<url|session #id>` mrkdwn in the reply's last block, a context block.
 * Its host is whichever preview last deployed the API, so callers should
 * re-home it (toDashboardUrl) before opening it.
 */
export function getSessionLinkFromReply(reply: SlackBotMessage): {
  url: string;
  sessionId: string;
} {
  const lastBlock = reply.blocks?.at(-1);
  expect(lastBlock?.type, "last block of the bot reply").toBe("context");
  const mrkdwn = lastBlock!.elements?.find((e) => e.type === "mrkdwn")?.text;
  const link = mrkdwn?.match(
    /<(https?:\/\/[^|>]+\/sessions\/(\d+))\|session #\2>/,
  );
  if (!link) {
    throw new Error(
      `Bot reply's context block has no "session #<id>" link: ${JSON.stringify(lastBlock)}`,
    );
  }
  return { url: link[1], sessionId: link[2] };
}
