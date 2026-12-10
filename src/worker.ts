import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";
import type { PluginPerformActionContext } from "@paperclipai/plugin-sdk/protocol";
import { changePost, createPost, getMember, MAX_IMAGE_BYTES, publishedPostId, UncertainPublication, uploadImage, type Image } from "./linkedin.js";
import { publishTaskTool } from "./manifest.js";
import { authorizationLink, exchangeCode, openToken, refreshAccessToken, sealToken } from "./oauth.js";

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

type AgentPublication = { postKey: string; url?: string };

type ManagedPost = {
  publisherId: string;
  memberUrn: string;
  commentary?: string;
  deleted?: boolean;
  revision: string;
};

type Publisher = ReturnType<typeof requireUser>;
type Connection = {
  expiresAt: number;
  memberName: string;
  memberUrn?: string;
  clientId: string;
  value: ReturnType<typeof sealToken>;
  refresh?: { value: ReturnType<typeof sealToken>; expiresAt: number };
};

function oauthStateKey(owner: Publisher, kind: "pending" | "connection") {
  return { scopeKind: "company" as const, scopeId: owner.companyId, stateKey: `oauth:${kind}:${owner.userId}` };
}

function oauthEncryptionContext({ userId, companyId }: Publisher, clientId: string) {
  // Preserve the key context used to seal existing browser connections.
  return JSON.stringify([{ userId, companyId }, clientId]);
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

    function taskReceipt(owner: Publisher, issueId: string) {
      return { scopeKind: "company" as const, scopeId: owner.companyId, stateKey: `task:${issueId}:publication` };
    }

    function managedPostKey(owner: Publisher, id: string) {
      return { scopeKind: "company" as const, scopeId: owner.companyId, stateKey: `managed-post:${id}` };
    }

    async function managementTarget(owner: Publisher, params: Record<string, unknown>) {
      const id = publishedPostId(params.url);
      if (!id) throw new Error("Choose a published LinkedIn post from Paperclip Social.");
      if (params.issueId !== undefined) {
        const issue = await task(owner, params.issueId);
        const receipt = await ctx.state.get(taskReceipt(owner, issue.id)) as { url?: string } | null;
        if (receipt?.url !== params.url) throw new Error("The task publication changed. Reload the task before continuing.");
      }
      const key = managedPostKey(owner, id);
      const post = await ctx.state.get(key) as ManagedPost | null;
      if ((!post && params.issueId === undefined) || (post && post.publisherId !== owner.userId)) {
        throw new Error("This publication is unavailable to the configured Paperclip publisher.");
      }
      return { id, key, post, revision: post?.revision ?? digest(id) };
    }

    async function task(owner: Publisher, issueId: unknown) {
      if (typeof issueId !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(issueId)) {
        throw new Error("Open the LinkedIn tab from a Paperclip task.");
      }
      const issue = await ctx.issues.get(issueId, owner.companyId);
      if (!issue || issue.companyId !== owner.companyId) throw new Error("This Paperclip task is unavailable.");
      return issue;
    }

    async function taskDocument(owner: Publisher, issueId: string, key: unknown) {
      if (typeof key !== "string" || !key || key.length > 200) throw new Error("Choose a task document.");
      const document = await ctx.issues.documents.get(issueId, key, owner.companyId);
      if (!document) throw new Error("The task document is no longer available.");
      return { key, body: document.body, version: digest(JSON.stringify([document.latestRevisionId, document.body])) };
    }

    async function taskDraft(owner: Publisher, params: Record<string, unknown>) {
      const issue = await task(owner, params.issueId);
      const documentKey = params.documentKey ?? null;
      let documentVersion: string | null = null;
      if (documentKey !== null) {
        const document = await taskDocument(owner, issue.id, documentKey);
        if (document.version !== params.documentVersion) throw new Error("The task document changed. Reload it before reviewing the post.");
        documentVersion = document.version;
      }
      const attachmentId = params.attachmentId ?? null;
      let image;
      if (attachmentId !== null) {
        const attachments = await ctx.issues.listAttachments(issue.id, owner.companyId);
        const attachment = attachments.find(candidate => candidate.id === attachmentId && candidate.issueId === issue.id);
        if (!attachment || !taskImage(attachment)) {
          throw new Error("Choose a PNG or JPEG attached to this task, up to 5 MiB.");
        }
        const content = await ctx.issues.getAttachmentContent(attachment.id, owner.companyId, { maxBytes: MAX_IMAGE_BYTES });
        if (!content || content.attachmentId !== attachment.id || content.sha256 !== attachment.sha256) {
          throw new Error("The task attachment changed. Choose it again before reviewing the post.");
        }
        image = { base64: content.contentBase64, mime: content.contentType, altText: params.altText };
      }
      return {
        draft: parsePost({ commentary: params.commentary, image }),
        image,
        issueId: issue.id,
        source: [issue.id, documentKey, documentVersion, attachmentId],
      };
    }

    function taskImage(attachment: { contentType: string; byteSize: number }) {
      return (attachment.contentType === "image/png" || attachment.contentType === "image/jpeg") &&
        attachment.byteSize <= MAX_IMAGE_BYTES;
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

    // Sign-in may start from any Paperclip page on the redirect URL's origin; LinkedIn
    // must return to the exact registered redirect URL.
    async function oauthClient(owner: Publisher, config: Record<string, unknown>, pageUrl: unknown, exact: boolean) {
      const id = typeof config.linkedinClientId === "string" ? config.linkedinClientId.trim() : "";
      const redirectUri = typeof config.linkedinRedirectUrl === "string" ? config.linkedinRedirectUrl.trim() : "";
      const redirect = URL.parse(redirectUri);
      if (!id || !redirect || redirect.protocol !== "https:" || redirect.username || redirect.password ||
          redirect.search || redirect.hash || !redirect.pathname.endsWith("/social")) {
        throw new Error("Configure the LinkedIn Client ID and HTTPS redirect URL shown under Company settings → Paperclip Social.");
      }
      const page = typeof pageUrl === "string" ? URL.parse(pageUrl) : null;
      if (exact ? pageUrl !== redirectUri : page?.origin !== redirect.origin) {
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

    async function publisher({ owner, config }: Awaited<ReturnType<typeof publisherConfig>>) {
      const connection = await ctx.state.get(oauthStateKey(owner, "connection")) as Connection | null;
      let token: string;
      if (connection) {
        token = await withOAuthLock(owner, () => connectedToken(owner, config));
      } else {
        if (!config.linkedinToken) throw new Error("Connect LinkedIn under Company settings → Paperclip Social before reviewing a post.");
        token = await resolveSecret(owner, config.linkedinToken, "linkedinToken", "the LinkedIn access token");
      }
      const version = config.linkedinApiVersion ?? "202608";
      if (typeof version !== "string" || !/^20\d{2}(0[1-9]|1[0-2])$/.test(version)) {
        throw new Error("Configure a supported LinkedIn API version in YYYYMM format.");
      }
      const member = await getMember(fetch, token);
      return { ...owner, token, version, member };
    }

    function decryptConnection(value: Connection["value"], secret: string, context: string) {
      try {
        return openToken(value, secret, context);
      } catch {
        throw new Error("Paperclip could not decrypt the LinkedIn connection. Reconnect under Company settings → Paperclip Social.");
      }
    }

    async function connectedToken(owner: Publisher, config: Record<string, unknown>) {
      const key = oauthStateKey(owner, "connection");
      const connection = await ctx.state.get(key) as Connection | null;
      if (!connection || connection.clientId !== config.linkedinClientId) {
        throw new Error("The LinkedIn app configuration changed. Reconnect under Company settings → Paperclip Social.");
      }
      const secret = await resolveSecret(owner, config.linkedinClientSecret, "linkedinClientSecret", "the LinkedIn Client Secret");
      const context = oauthEncryptionContext(owner, connection.clientId);
      if (connection.expiresAt > Date.now()) return decryptConnection(connection.value, secret, context);
      if (!connection.refresh || connection.refresh.expiresAt <= Date.now() || !connection.memberUrn) {
        throw new Error("The LinkedIn connection expired. Reconnect under Company settings → Paperclip Social.");
      }
      const refreshContext = `${context}:refresh`;
      const refreshToken = decryptConnection(connection.refresh.value, secret, refreshContext);
      const next = await refreshAccessToken(fetch, { id: connection.clientId, secret }, refreshToken);
      const refresh = next.refreshToken || next.refreshExpiresAt !== undefined ? {
        value: next.refreshToken ? sealToken(next.refreshToken, secret, refreshContext) : connection.refresh.value,
        expiresAt: Math.min(next.refreshExpiresAt ?? connection.refresh.expiresAt, connection.refresh.expiresAt),
      } : connection.refresh;
      const member = await getMember(fetch, next.token);
      if (member.urn !== connection.memberUrn) throw new Error("LinkedIn returned a different profile. Reconnect under Company settings → Paperclip Social.");
      await ctx.state.set(key, {
        ...connection, expiresAt: next.expiresAt, value: sealToken(next.token, secret, context), refresh, memberName: member.name,
      } satisfies Connection);
      return next.token;
    }

    function draftKey(account: Awaited<ReturnType<typeof publisher>>, draft: ReturnType<typeof parsePost>) {
      const hash = createHash("sha256")
        .update(JSON.stringify([account.userId, account.member.urn, draft.commentary,
          draft.image?.mime, draft.image?.altText]))
        .update(draft.image?.bytes ?? "")
        .digest("hex");
      return { scopeKind: "company" as const, scopeId: account.companyId, stateKey: `post:${hash}` };
    }

    async function submit(draft: ReturnType<typeof parsePost>, account: Awaited<ReturnType<typeof publisher>>,
      key: ReturnType<typeof draftKey>, previous: PostState) {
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
      await ctx.state.set(managedPostKey(account, post.id), {
        publisherId: account.userId, memberUrn: account.member.urn, commentary: draft.commentary,
        revision: randomBytes(16).toString("hex"),
      } satisfies ManagedPost);
      return post;
    }

    ctx.tools.register(publishTaskTool.name, publishTaskTool, async (input, run) => {
      try {
        const config = await ctx.config.get(run.companyId);
        const agents = typeof config.publisherAgentIds === "string" ? config.publisherAgentIds.split(",").map(id => id.trim()) : [];
        if (!run.agentId || !run.runId || !run.companyId || !agents.includes(run.agentId) ||
            typeof config.publisherUserId !== "string" || !config.publisherUserId) {
          throw new Error("This Paperclip agent has no LinkedIn publishing delegation.");
        }
        const owner = { companyId: run.companyId, userId: config.publisherUserId };
        const params = input as Record<string, unknown> | null;
        const issue = await task(owner, params?.issueId);
        if (issue.assigneeAgentId !== run.agentId || issue.status !== "in_progress" ||
            (issue.checkoutRunId !== run.runId && issue.executionRunId !== run.runId)) {
          throw new Error("Publish from the assigned LinkedIn task in its active checkout run.");
        }
        const document = await taskDocument(owner, issue.id, params?.documentKey);
        const publicationKey = { ...taskReceipt(owner, issue.id), stateKey: `task-post:${issue.id}:${document.key}` };
        const publicationLock = `${owner.companyId}:${publicationKey.stateKey}`;
        if (sending.has(publicationLock)) throw new Error("This task document is already being published.");
        sending.add(publicationLock);
        try {
          const reservation = await ctx.state.get(publicationKey) as AgentPublication | null;
          const priorKey = reservation && { ...publicationKey, stateKey: reservation.postKey };
          const prior = priorKey && await ctx.state.get(priorKey) as PostState | null;
          if (prior?.status === "sending" || prior?.status === "uncertain") {
            throw new Error("LinkedIn did not confirm the prior attempt. Check the profile before trying again.");
          }
          const publishedUrl = reservation?.url ?? (prior?.status === "published" ? prior.url : undefined);
          if (publishedUrl && reservation) {
            const publishedId = publishedPostId(publishedUrl);
            const managed = publishedId ? await ctx.state.get(managedPostKey(owner, publishedId)) as ManagedPost | null : null;
            if (managed?.deleted) throw new Error("This publication was deleted. Prepare a new task document for an explicitly requested replacement.");
            await ctx.state.set(publicationKey, { ...reservation, url: publishedUrl });
            await ctx.state.set(taskReceipt(owner, issue.id), { url: publishedUrl });
            return { content: `Already published on LinkedIn: ${publishedUrl}`, data: { url: publishedUrl } };
          }
          const { draft } = await taskDraft(owner, { ...params, documentVersion: document.version, commentary: document.body });
          if (!draft.image && config.requireDelegatedImage !== false) {
            throw new Error("Select a PNG or JPEG attached to this task and provide its alt text before publishing.");
          }
          const account = await publisher({ owner, config });
          const key = draftKey(account, draft);
          const postLock = `${key.scopeId}:${key.stateKey}`;
          if (sending.has(postLock)) throw new Error("This LinkedIn post is already being processed.");
          sending.add(postLock);
          try {
            const previous = await ctx.state.get(key) as PostState | null;
            if (previous?.status === "sending" || previous?.status === "uncertain") {
              throw new Error("LinkedIn did not confirm the prior attempt. Check the profile before trying again.");
            }
            await ctx.state.set(publicationKey, { postKey: key.stateKey } satisfies AgentPublication);
            const post = previous?.status === "published" ? previous : await submit(draft, account, key, previous ?? { status: "reviewed" });
            if (!post.url) throw new Error("The publication has no confirmed LinkedIn link.");
            await ctx.state.set(publicationKey, { postKey: key.stateKey, url: post.url } satisfies AgentPublication);
            await ctx.state.set(taskReceipt(owner, issue.id), { url: post.url });
            return { content: `Published on LinkedIn: ${post.url}`, data: { url: post.url } };
          } finally {
            sending.delete(postLock);
          }
        } finally {
          sending.delete(publicationLock);
        }
      } catch (error) {
        return { error: error instanceof Error ? error.message : "LinkedIn publication failed." };
      }
    });

    ctx.actions.register("who-am-i", async (_params, context) => requireUser(context));
    ctx.actions.register("linkedin-connection", async (_params, context) => {
      const owner = requireUser(context);
      const config = await ctx.config.get(owner.companyId);
      if (config.publisherUserId !== owner.userId) return { status: "unconfigured" };
      const connection = await ctx.state.get(oauthStateKey(owner, "connection")) as Connection | null;
      if (!connection) return { status: config.linkedinToken ? "manual" : "disconnected" };
      if (connection.clientId !== config.linkedinClientId) return { status: "expired" };
      const refreshExpiresAt = connection.refresh?.expiresAt;
      const canRefresh = Boolean(connection.memberUrn && refreshExpiresAt && refreshExpiresAt > Date.now());
      if (connection.expiresAt <= Date.now() && !canRefresh) return { status: "expired" };
      try {
        const secret = await resolveSecret(owner, config.linkedinClientSecret, "linkedinClientSecret", "the LinkedIn Client Secret");
        const context = oauthEncryptionContext(owner, connection.clientId);
        if (connection.expiresAt > Date.now()) decryptConnection(connection.value, secret, context);
        else if (connection.refresh) decryptConnection(connection.refresh.value, secret, `${context}:refresh`);
      } catch {
        return { status: "expired" };
      }
      return { status: "connected", memberName: connection.memberName, expiresAt: connection.expiresAt,
        refreshExpiresAt: canRefresh ? refreshExpiresAt : undefined };
    });
    ctx.actions.register("linkedin-oauth-start", async (params, context) => {
      const { owner, config } = await publisherConfig(context);
      return withOAuthLock(owner, async () => {
        const client = await oauthClient(owner, config, params.pageUrl, false);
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
        const client = await oauthClient(owner, config, params.pageUrl, true);
        const key = oauthStateKey(owner, "pending");
        const pending = await ctx.state.get(key) as {
          stateHash: string; clientId: string; redirectUri: string; expiresAt: number;
        } | null;
        if (!pending || pending.expiresAt <= Date.now() || pending.stateHash !== digest(state) ||
            pending.clientId !== client.id || pending.redirectUri !== client.redirectUri) {
          throw new Error("This LinkedIn sign-in expired or was already used. Start the connection again.");
        }
        await ctx.state.delete(key);
        const { token, expiresAt, refreshToken, refreshExpiresAt } = await exchangeCode(fetch, client, code);
        const member = await getMember(fetch, token);
        const context = oauthEncryptionContext(owner, client.id);
        const refresh = refreshToken && refreshExpiresAt ? {
          value: sealToken(refreshToken, client.secret, `${context}:refresh`), expiresAt: refreshExpiresAt,
        } : undefined;
        await ctx.state.set(oauthStateKey(owner, "connection"), {
          clientId: client.id,
          expiresAt,
          memberName: member.name,
          memberUrn: member.urn,
          value: sealToken(token, client.secret, context),
          ...(refresh && { refresh }),
        } satisfies Connection);
        return { status: "connected", memberName: member.name, expiresAt, refreshExpiresAt: refresh?.expiresAt };
      });
    });
    ctx.actions.register("task-inputs", async (params, context) => {
      const { owner } = await publisherConfig(context);
      const issue = await task(owner, params.issueId);
      const [documents, attachments, receipt] = await Promise.all([
        ctx.issues.documents.list(issue.id, owner.companyId),
        ctx.issues.listAttachments(issue.id, owner.companyId),
        ctx.state.get(taskReceipt(owner, issue.id)),
      ]);
      return {
        documents: documents.map(({ key, title }) => ({ key, title })),
        attachments: attachments.filter(taskImage).map(({ id, originalFilename }) => ({ id, name: originalFilename })),
        receipt,
      };
    });

    ctx.actions.register("task-document", async (params, context) => {
      const { owner } = await publisherConfig(context);
      const issue = await task(owner, params.issueId);
      return taskDocument(owner, issue.id, params.documentKey);
    });

    ctx.actions.register("post-management", async (params, context) => {
      const { owner } = await publisherConfig(context);
      const { post, revision } = await managementTarget(owner, params);
      return { revision, commentary: post?.commentary, deleted: post?.deleted === true };
    });

    ctx.actions.register("manage-published-post", async (params, context) => {
      const settings = await publisherConfig(context);
      const id = publishedPostId(params.url);
      if (!id) throw new Error("Choose a published LinkedIn post from Paperclip Social.");
      const lock = `${settings.owner.companyId}:manage:${id}`;
      if (sending.has(lock)) throw new Error("This LinkedIn post is already being changed.");
      sending.add(lock);
      try {
        const { key, post, revision } = await managementTarget(settings.owner, params);
        if (post?.deleted) throw new Error("This LinkedIn post was already deleted.");
        if (params.revision !== revision) throw new Error("The saved post changed. Open the post controls again.");
        const deleting = params.operation === "delete" && params.confirmDelete === true;
        if (!deleting && params.operation !== "edit") throw new Error("Confirm deletion or choose to edit the post text.");
        const operation = deleting ? { delete: true as const } : { commentary: parsePost({ commentary: params.commentary }).commentary };
        const account = await publisher(settings);
        if (post && post.memberUrn !== account.member.urn) throw new Error("Reconnect the LinkedIn profile that published this post.");
        await changePost(fetch, account.token, account.version, id, operation);
        const updated: ManagedPost = {
          publisherId: account.userId, memberUrn: account.member.urn, revision: randomBytes(16).toString("hex"),
          ...(deleting ? { deleted: true } : { commentary: "commentary" in operation ? operation.commentary : undefined }),
        };
        await ctx.state.set(key, updated);
        return { revision: updated.revision, commentary: updated.commentary, deleted: updated.deleted === true };
      } finally {
        sending.delete(lock);
      }
    });

    async function prepare(params: Record<string, unknown>, context: PluginPerformActionContext) {
      const settings = await publisherConfig(context);
      const taskInput = params.issueId === undefined ? undefined : await taskDraft(settings.owner, params);
      const draft = taskInput?.draft ?? parsePost(params);
      const account = await publisher(settings);
      const key = draftKey(account, draft);
      const revision = taskInput ? `task-review:${digest(JSON.stringify([key.stateKey, taskInput.source]))}` : key.stateKey;
      const scopedReview = { ...key, stateKey: revision };
      return { account, draft, key, revision, scopedReview, taskInput };
    }

    ctx.actions.register("preview", async (params, context) => {
      const { account, key, revision, scopedReview, taskInput } = await prepare(params, context);
      const lock = `${key.scopeId}:${key.stateKey}`;
      if (sending.has(lock)) throw new Error("This revision is already being processed.");
      sending.add(lock);
      try {
        const existing = await ctx.state.get(key) as PostState | null;
        if (!existing) await ctx.state.set(key, { status: "reviewed" });
        if (taskInput && (!existing || existing.status === "reviewed")) await ctx.state.set(scopedReview, true);
        return { revision, member: account.member.name, status: existing?.status ?? "reviewed", url: existing?.url, image: taskInput?.image };
      } finally {
        sending.delete(lock);
      }
    });

    ctx.actions.register("publish", async (params, context) => {
      const { account, draft, key, revision, scopedReview, taskInput } = await prepare(params, context);
      if (params.revision !== revision || (taskInput && await ctx.state.get(scopedReview) !== true)) {
        throw new Error("Review this exact version and LinkedIn profile before publishing.");
      }
      const lock = `${key.scopeId}:${key.stateKey}`;
      if (sending.has(lock)) throw new Error("This publication is already in progress.");
      sending.add(lock);
      try {
        const previous = await ctx.state.get(key) as PostState | null;
        if (previous?.status === "published") {
          if (taskInput) await ctx.state.set(taskReceipt(account, taskInput.issueId), { url: previous.url });
          return { id: previous.id, url: previous.url };
        }
        if (!previous || previous.status !== "reviewed") {
          throw new Error("This revision cannot be submitted again. Check the LinkedIn profile for a previous publication.");
        }

        const post = await submit(draft, account, key, previous);
        if (taskInput) await ctx.state.set(taskReceipt(account, taskInput.issueId), { url: post.url });
        return post;
      } finally {
        sending.delete(lock);
      }
    });
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
