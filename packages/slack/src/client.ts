// The slice of the Slack Web API the bot uses. Bolt's `app.client` fits it; tests pass a fake.
// There is deliberately no way to post anywhere but the DM opened with the owner.

export type Block = Record<string, unknown>;

export interface SlackClient {
  conversations: {
    open(args: { users: string }): Promise<{ channel?: { id?: string } }>;
  };
  chat: {
    postMessage(args: { channel: string; text: string; blocks: Block[]; unfurl_links?: boolean; unfurl_media?: boolean }): Promise<{ ts?: string; channel?: string }>;
    update(args: { channel: string; ts: string; text: string; blocks: Block[] }): Promise<unknown>;
  };
  views: {
    open(args: { trigger_id: string; view: Block }): Promise<unknown>;
  };
}
