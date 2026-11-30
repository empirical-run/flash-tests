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
 * Returns the web URL of the Empirical session linked from a bot reply.
 * The link is a mrkdwn `<url|session #id>` in the reply's context block.
 */
export function getSessionLinkFromReply(reply: SlackBotMessage): string {
  const contextTexts = (reply.blocks ?? [])
    .filter((block) => block.type === "context")
    .flatMap((block) => block.elements ?? [])
    .map((element) => element.text ?? "");
  const link = contextTexts
    .map((text) =>
      text.match(/<(https?:\/\/[^|>]+\/sessions\/(\d+))\|session #\2>/),
    )
    .find((match) => match !== null);
  if (!link) {
    throw new Error(
      `Bot reply has no "session #<id>" link in a context block: ${JSON.stringify(reply.blocks)}`,
    );
  }
  return link[1];
}
