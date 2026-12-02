import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";
import type { PluginPerformActionContext } from "@paperclipai/plugin-sdk/protocol";
import { createPost, getMember, MAX_IMAGE_BYTES, UncertainPublication, uploadImage, type Image } from "./linkedin.js";
import { authorizationLink, exchangeCode, openToken, sealToken } from "./oauth.js";

function parsePost(params: Record<string, unknown>) {
  const commentary = typeof params.commentary === "string" ? params.commentary.trim() : "";
  if (!commentary || Array.from(commentary).length > 3000) {
    throw new Error("Enter a post between 1 and 3,000 characters.");
  }
  if (params.image == null) return { commentary };
  if (typeof params.image !== "object") throw new Error("Select a PNG or JPEG image.");
  const { base64, mime, altText } = params.image as Record<string, unknown>;
  if ((mime !== "image/png" && mime !== "image/jpeg") || typeof base64 !== "string" ||
      base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) ||
      typeof altText !== "string" || !altText.trim() || Array.from(altText.trim()).length > 300) {
    throw new Error("Select a PNG or JPEG up to 5 MiB and add up to 300 characters of alt text.");
  }
  const bytes = Buffer.from(base64, "base64");
  const signature = mime === "image/png" ? "89504e470d0a1a0a" : "ffd8ff";
  if (bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== base64 ||
      !bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, "hex"))) {
    throw new Error("The uploaded file does not match its declared image format.");
  }
  return { commentary, image: { bytes, mime, altText: altText.trim() } satisfies Image };
}

function requireUser(context: PluginPerformActionContext) {
  if (context.actor.type !== "user" || !context.actor.userId || !context.companyId) {
    throw new Error("Open Paperclip Social from a signed-in company workspace.");
  }
  return { userId: context.actor.userId, companyId: context.companyId };
}

type PostState = {
  status: "reviewed" | "sending" | "uncertain" | "published";
  id?: string;
  url?: string;
  imageId?: string;
};

type Publisher = ReturnType<typeof requireUser>;
type Connection = {
  expiresAt: number;
  memberName: string;
  clientId: string;
  value: ReturnType<typeof sealToken>;
};

function oauthStateKey(owner: Publisher, kind: "pending" | "connection") {
  return { scopeKind: "company" as const, scopeId: owner.companyId, stateKey: `oauth:${kind}:${owner.userId}` };
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

const plugin = definePlugin({
  async setup(ctx) {
    const sending = new Set<string>();
    const connecting = new Set<string>();

    async function publisherConfig(context: PluginPerformActionContext) {
      const owner = requireUser(context);
      const config = await ctx.config.get(owner.companyId);
      if (config.publisherUserId !== owner.userId) throw new Error("This Paperclip user is not configured to publish.");
      return { owner, config };
    }

    async function resolveSecret(owner: Publisher, ref: unknown, configPath: string, label: string) {
      if (!ref || typeof ref !== "object" || !("type" in ref) || ref.type !== "secret_ref" ||
          !("secretId" in ref) || typeof ref.secretId !== "string") {
        throw new Error(`Select ${label} from Paperclip Secrets in the plugin configuration.`);
      }
      return ctx.secrets.resolve(ref as Parameters<typeof ctx.secrets.resolve>[0], {
        companyId: owner.companyId, configPath,
      });
    }

    async function oauthClient(owner: Publisher, config: Record<string, unknown>, pageUrl: unknown) {
      const id = typeof config.linkedinClientId === "string" ? config.linkedinClientId.trim() : "";
      const redirectUri = typeof config.linkedinRedirectUrl === "string" ? config.linkedinRedirectUrl.trim() : "";
      const redirect = URL.parse(redirectUri);
      if (!id || !redirect || redirect.protocol !== "https:" || redirect.username || redirect.password ||
          redirect.search || redirect.hash || !redirect.pathname.endsWith("/social")) {
        throw new Error("Configure the LinkedIn Client ID and HTTPS redirect URL shown under Publisher setup.");
      }
      if (pageUrl !== redirectUri) {
        throw new Error("Open Paperclip Social from the exact HTTPS address registered as your LinkedIn redirect URL.");
      }
      const secret = await resolveSecret(owner, config.linkedinClientSecret, "linkedinClientSecret", "the LinkedIn Client Secret");
      return { id, secret, redirectUri };
    }

    async function withOAuthLock<T>(owner: Publisher, operation: () => Promise<T>) {
      const lock = JSON.stringify([owner.companyId, owner.userId]);
      if (connecting.has(lock)) throw new Error("A LinkedIn sign-in is already being processed.");
      connecting.add(lock);
      try {
        return await operation();
      } finally {
        connecting.delete(lock);
      }
    }

    async function publisher(context: PluginPerformActionContext) {
      const { owner, config } = await publisherConfig(context);
      const connection = await ctx.state.get(oauthStateKey(owner, "connection")) as Connection | null;
      let token: string;
      if (connection) {
        if (connection.expiresAt <= Date.now() || connection.clientId !== config.linkedinClientId) {
          throw new Error("Your LinkedIn connection expired or its app changed. Reconnect under Publisher setup.");
        }
        const secret = await resolveSecret(owner, config.linkedinClientSecret, "linkedinClientSecret", "the LinkedIn Client Secret");
        try {
          token = openToken(connection.value, secret, JSON.stringify([owner, connection.clientId]));
        } catch {
          throw new Error("The LinkedIn app secret changed. Reconnect under Publisher setup.");
        }
      } else {
        if (!config.linkedinToken) throw new Error("Connect LinkedIn under Publisher setup before reviewing a post.");
        token = await resolveSecret(owner, config.linkedinToken, "linkedinToken", "the LinkedIn access token");
      }
      const version = config.linkedinApiVersion ?? "202608";
      if (typeof version !== "string" || !/^20\d{2}(0[1-9]|1[0-2])$/.test(version)) {
        throw new Error("Configure a supported LinkedIn API version in YYYYMM format.");
      }
      const member = await getMember(fetch, token);
      return { ...owner, token, version, member };
    }

    function draftKey(account: Awaited<ReturnType<typeof publisher>>, draft: ReturnType<typeof parsePost>) {
      const hash = createHash("sha256")
        .update(JSON.stringify([account.userId, account.member.urn, draft.commentary,
          draft.image?.mime, draft.image?.altText]))
        .update(draft.image?.bytes ?? "")
        .digest("hex");
      return { scopeKind: "company" as const, scopeId: account.companyId, stateKey: `post:${hash}` };
    }

    ctx.actions.register("who-am-i", async (_params, context) => requireUser(context));
    ctx.actions.register("linkedin-connection", async (_params, context) => {
      const owner = requireUser(context);
      const config = await ctx.config.get(owner.companyId);
      if (config.publisherUserId !== owner.userId) return { status: "unconfigured" };
      const connection = await ctx.state.get(oauthStateKey(owner, "connection")) as Connection | null;
      if (!connection) return { status: config.linkedinToken ? "manual" : "disconnected" };
      if (connection.expiresAt <= Date.now() || connection.clientId !== config.linkedinClientId) return { status: "expired" };
      return { status: "connected", memberName: connection.memberName, expiresAt: connection.expiresAt };
    });
    ctx.actions.register("linkedin-oauth-start", async (params, context) => {
      const { owner, config } = await publisherConfig(context);
      return withOAuthLock(owner, async () => {
        const client = await oauthClient(owner, config, params.pageUrl);
        const state = randomBytes(32).toString("base64url");
        await ctx.state.set(oauthStateKey(owner, "pending"), {
          stateHash: digest(state),
          clientId: client.id,
          redirectUri: client.redirectUri,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return { url: authorizationLink(client, state) };
      });
    });
    ctx.actions.register("linkedin-oauth-complete", async (params, context) => {
      const { owner, config } = await publisherConfig(context);
      if (typeof params.state !== "string" || !/^[\w-]{43}$/.test(params.state) ||
          typeof params.code !== "string" || !params.code || params.code.length > 4096) {
        throw new Error("LinkedIn returned an incomplete sign-in response. Start the connection again.");
      }
      const { code, state } = params;
      return withOAuthLock(owner, async () => {
        const client = await oauthClient(owner, config, params.pageUrl);
        const key = oauthStateKey(owner, "pending");
        const pending = await ctx.state.get(key) as {
          stateHash: string; clientId: string; redirectUri: string; expiresAt: number;
        } | null;
        if (!pending || pending.expiresAt <= Date.now() || pending.stateHash !== digest(state) ||
            pending.clientId !== client.id || pending.redirectUri !== client.redirectUri) {
          throw new Error("This LinkedIn sign-in expired or was already used. Start the connection again.");
        }
        await ctx.state.delete(key);
        const { token, expiresAt } = await exchangeCode(fetch, client, code);
        const member = await getMember(fetch, token);
        await ctx.state.set(oauthStateKey(owner, "connection"), {
          clientId: client.id,
          expiresAt,
          memberName: member.name,
          value: sealToken(token, client.secret, JSON.stringify([owner, client.id])),
        } satisfies Connection);
        return { status: "connected", memberName: member.name, expiresAt };
      });
    });
    ctx.actions.register("preview", async (params, context) => {
      const draft = parsePost(params);
      const account = await publisher(context);
      const key = draftKey(account, draft);
      const lock = `${key.scopeId}:${key.stateKey}`;
      if (sending.has(lock)) throw new Error("This revision is already being processed.");
      sending.add(lock);
      try {
        const existing = await ctx.state.get(key) as PostState | null;
        if (!existing) await ctx.state.set(key, { status: "reviewed" });
        return { revision: key.stateKey, member: account.member.name, status: existing?.status ?? "reviewed", url: existing?.url };
      } finally {
        sending.delete(lock);
      }
    });

    ctx.actions.register("publish", async (params, context) => {
      const draft = parsePost(params);
      const account = await publisher(context);
      const key = draftKey(account, draft);
      if (params.revision !== key.stateKey) throw new Error("Review this exact version and LinkedIn profile before publishing.");
      const lock = `${key.scopeId}:${key.stateKey}`;
      if (sending.has(lock)) throw new Error("This publication is already in progress.");
      sending.add(lock);
      try {
        const previous = await ctx.state.get(key) as PostState | null;
        if (previous?.status === "published") return { id: previous.id, url: previous.url };
        if (!previous || previous.status !== "reviewed") {
          throw new Error("This revision cannot be submitted again. Check the LinkedIn profile for a previous publication.");
        }

        let imageId = previous.imageId;
        if (draft.image && !imageId) {
          imageId = await uploadImage(fetch, account.token, account.version, account.member.urn, draft.image);
        }
        const imageState = imageId ? { imageId } : {};
        await ctx.state.set(key, { status: "sending", ...imageState });
        let post;
        try {
          post = await createPost(fetch, account.token, account.version, account.member.urn, draft.commentary,
            draft.image && imageId ? { id: imageId, altText: draft.image.altText } : undefined);
        } catch (error) {
          await ctx.state.set(key, { status: error instanceof UncertainPublication ? "uncertain" : "reviewed", ...imageState });
          throw error;
        }
        await ctx.state.set(key, { status: "published", ...post });
        return post;
      } finally {
        sending.delete(lock);
      }
    });
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
