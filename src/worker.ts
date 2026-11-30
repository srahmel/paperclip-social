import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";
import type { PluginPerformActionContext } from "@paperclipai/plugin-sdk/protocol";
import { createPost, getMember, MAX_IMAGE_BYTES, UncertainPublication, uploadImage, type Image } from "./linkedin.js";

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

const plugin = definePlugin({
  async setup(ctx) {
    const sending = new Set<string>();

    async function publisher(context: PluginPerformActionContext) {
      const { companyId, userId } = requireUser(context);
      const config = await ctx.config.get(companyId);
      if (config.publisherUserId !== userId) throw new Error("This Paperclip user is not configured to publish.");
      const ref = config.linkedinToken;
      if (!ref || typeof ref !== "object" || !("type" in ref) || ref.type !== "secret_ref" ||
          !("secretId" in ref) || typeof ref.secretId !== "string") {
        throw new Error("Bind a LinkedIn access token from Paperclip Secrets.");
      }
      const token = await ctx.secrets.resolve(ref as Parameters<typeof ctx.secrets.resolve>[0], {
        companyId,
        configPath: "linkedinToken",
      });
      const version = config.linkedinApiVersion ?? "202608";
      if (typeof version !== "string" || !/^20\d{2}(0[1-9]|1[0-2])$/.test(version)) {
        throw new Error("Configure a supported LinkedIn API version in YYYYMM format.");
      }
      const member = await getMember(fetch, token);
      return { companyId, userId, token, version, member };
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
