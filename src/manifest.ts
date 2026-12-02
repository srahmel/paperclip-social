import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

const secretRefSchema = {
  type: "object",
  format: "secret-ref",
  properties: {
    type: { const: "secret_ref" },
    secretId: { type: "string", format: "uuid" },
    version: { anyOf: [{ const: "latest" }, { type: "integer", minimum: 1 }] },
  },
  required: ["type", "secretId"],
};

const manifest: PaperclipPluginManifestV1 = {
  id: "srahmel.paperclip-social",
  apiVersion: 1,
  version: "0.2.0",
  displayName: "Paperclip Social",
  description: "Review and publish personal LinkedIn posts directly from Paperclip.",
  author: "Encurio",
  categories: ["connector"],
  capabilities: ["http.outbound", "secrets.read-ref", "plugin.state.read", "plugin.state.write", "ui.page.register", "ui.sidebar.register"],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  instanceConfigSchema: {
    type: "object",
    properties: {
      publisherUserId: {
        type: "string",
        title: "Authorized Paperclip user ID",
        description: "In the same company, open Paperclip Social → Publisher setup and choose Show my Paperclip user ID. Use the ID shown there.",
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
        description: "Copy the HTTPS redirect URL shown under Paperclip Social → Publisher setup. Register the same URL on your LinkedIn app's Auth tab.",
      },
      linkedinToken: {
        ...secretRefSchema,
        title: "LinkedIn access token secret (manual setup)",
        description: "Optional legacy setup for an existing member access token. Use Connect LinkedIn under Publisher setup for browser sign-in.",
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
      { type: "page", id: "social-page", routePath: "social", displayName: "Paperclip Social", exportName: "SocialPage" },
      { type: "sidebar", id: "social-link", displayName: "Paperclip Social", exportName: "SocialSidebar" },
    ],
  },
};

export default manifest;
