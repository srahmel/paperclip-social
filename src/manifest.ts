import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

const manifest: PaperclipPluginManifestV1 = {
  id: "srahmel.paperclip-social",
  apiVersion: 1,
  version: "0.1.1",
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
      linkedinToken: {
        type: "object",
        format: "secret-ref",
        title: "LinkedIn access token secret",
        description: "In LinkedIn Developers, enable Share on LinkedIn and Sign In with LinkedIn using OpenID Connect for your app. In Docs and Tools → Token Generator, choose 3-legged OAuth and select w_member_social, openid, and profile. Sign in with the personal profile that should publish. Save the Access Token in this company's Paperclip Secrets and select it here. The Publisher setup panel has a direct link to the generator.",
        properties: {
          type: { const: "secret_ref" },
          secretId: { type: "string", format: "uuid" },
          version: { anyOf: [{ const: "latest" }, { type: "integer", minimum: 1 }] },
        },
        required: ["type", "secretId"],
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
