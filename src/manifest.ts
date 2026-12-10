import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

export const publishTaskTool = {
  name: "publish-task-post",
  displayName: "Publish task post to LinkedIn",
  description: "Publish the final LinkedIn document and optional image from the agent's assigned, checked-out publication task. Returns the public LinkedIn URL and is safe to retry for the same document.",
  parametersSchema: {
    type: "object",
    properties: {
      issueId: { type: "string", description: "ID of the publication task checked out by this run." },
      documentKey: { type: "string", description: "Key of the task document containing only the final public post text." },
      attachmentId: { type: "string", description: "ID of the chosen PNG or JPEG attached to the same task. Required unless text-only agent publishing is enabled." },
      altText: { type: "string", description: "Required text alternative for the chosen image." },
    },
    required: ["issueId", "documentKey"],
    additionalProperties: false,
  },
} satisfies NonNullable<PaperclipPluginManifestV1["tools"]>[number];

const secretRefSchema = {
  type: "string",
  format: "secret-ref",
};

const manifest: PaperclipPluginManifestV1 = {
  id: "srahmel.paperclip-social",
  apiVersion: 1,
  version: "0.5.0",
  displayName: "Paperclip Social",
  description: "Let authorized agents publish their LinkedIn publication tasks to a connected personal profile.",
  author: "Encurio",
  categories: ["connector"],
  capabilities: [
    "http.outbound", "secrets.read-ref", "plugin.state.read", "plugin.state.write",
    "issues.read", "issue.documents.read", "issue.attachments.read", "agent.tools.register",
    "ui.page.register", "ui.detailTab.register", "instance.settings.register",
  ],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  tools: [publishTaskTool],
  instanceConfigSchema: {
    type: "object",
    properties: {
      publisherUserId: {
        type: "string",
        title: "Authorized Paperclip user ID",
        description: "In the same company, open Company settings → Paperclip Social and choose Show my Paperclip user ID. Use the ID shown there.",
      },
      publisherAgentIds: {
        type: "string",
        title: "Authorized publishing agents",
        description: "Comma-separated Paperclip agent IDs delegated to publish their assigned LinkedIn tasks using the connected profile.",
      },
      requireDelegatedImage: {
        type: "boolean",
        title: "Require an image for agent publications",
        description: "Require the agent to select a task image and provide alt text before it publishes a post.",
        default: true,
      },
      linkedinClientId: {
        type: "string",
        title: "LinkedIn Client ID",
        description: "Use the Client ID on the Auth tab of your own LinkedIn developer app.",
      },
      linkedinClientSecret: {
        ...secretRefSchema,
        title: "LinkedIn Client Secret",
        description: "Save the Client Secret in this company's Paperclip Secrets and select it here.",
      },
      linkedinRedirectUrl: {
        type: "string",
        title: "LinkedIn redirect URL",
        description: "Copy the HTTPS redirect URL shown under Company settings → Paperclip Social. Register the same URL on your LinkedIn app's Auth tab.",
      },
      linkedinToken: {
        ...secretRefSchema,
        title: "LinkedIn access token secret (manual setup)",
        description: "Optional legacy setup for an existing member access token. Use Connect LinkedIn under Company settings → Paperclip Social for browser sign-in.",
      },
      linkedinApiVersion: {
        type: "string",
        title: "LinkedIn API version (YYYYMM)",
        description: "Keep the default unless you need to switch to another supported LinkedIn API version.",
        default: "202608",
      },
    },
  },
  ui: {
    slots: [
      { type: "companySettingsPage", id: "social-settings", routePath: "social", displayName: "Paperclip Social", exportName: "SocialSettingsPage" },
      // Kept only as the OAuth return target for redirect URLs registered as /:companyPrefix/social.
      { type: "page", id: "social-page", routePath: "social", displayName: "Paperclip Social", exportName: "SocialPage" },
      { type: "detailTab", id: "linkedin-task", displayName: "LinkedIn", exportName: "LinkedInTaskTab", entityTypes: ["issue"] },
    ],
  },
};

export default manifest;
