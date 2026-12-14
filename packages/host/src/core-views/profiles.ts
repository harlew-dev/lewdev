/**
 * Profiles: the settings of the profile in use, and New profile. Switching is
 * the UI's job (it rebuilds the API client and the plugin host), so these
 * views save the config and return `switchProfile` for the UI to act on.
 */
import {
  type AccountInfo,
  deleteProfile,
  describeError,
  listProfiles,
  loadConfig,
  normalizeApiUrl,
  normalizeProfileName,
  profileNameFromUrl,
  saveConfig,
} from "@lewdev/core";
import { type DetailField, defineView, type ViewContribution, view } from "@lewdev/plugin-api";

import type { PluginHost } from "../host.js";
import { formError, formValues, text } from "./common.js";
import { formatDateTime, safeHost } from "./format.js";

/** Why profiles can't change here: SB_API_URL / SB_API_TOKEN override them. */
export function profileOverride(env: Record<string, string | undefined>): string | null {
  const names = ["SB_API_URL", "SB_API_TOKEN"].filter((name) => env[name]?.trim());
  if (names.length === 0) return null;
  return `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} set, so lewdev uses ${
    names.length === 1 ? "it" : "them"
  } instead of saved profiles. Unset ${names.length === 1 ? "it" : "them"} to manage profiles.`;
}

/** A new profile's values checked and normalised; throws a message for the form. */
export function newProfileInput(
  values: { name: string; apiUrl: string; apiToken: string },
  existing: string[],
): { name: string; apiUrl: string; apiToken: string } {
  if (!values.apiUrl) throw new Error("API URL is required.");
  if (!values.apiToken) throw new Error("API token is required.");
  const apiUrl = normalizeApiUrl(values.apiUrl);
  const raw = values.name || profileNameFromUrl(apiUrl);
  if (!raw) throw new Error("Profile name is required.");
  const name = normalizeProfileName(raw);
  if (existing.includes(name)) {
    throw new Error(`A profile named ${name} already exists. Choose another name.`);
  }
  return { name, apiUrl, apiToken: values.apiToken };
}

export function profileViews(host: PluginHost): ViewContribution<never>[] {
  return [
    defineView<null>({
      id: "profile",
      title: "Profile settings",
      placement: "page",
      render: async () => {
        const override = profileOverride(host.env);
        const profile = host.profile;
        if (!profile) {
          return view.message({
            title: "No profile is set up.",
            body: override ?? "Add a profile to connect lewdev to an AerolVM server.",
            tone: "warn",
            actions: override
              ? []
              : [{ id: "new", title: "New profile", style: "primary", shortcut: "n" }],
          });
        }
        let account: AccountInfo | null = null;
        let accountError: string | null = null;
        try {
          account = (await host.core?.whoami()) ?? null;
        } catch (error) {
          accountError = describeError(error);
        }
        const others = (await listProfiles(host.env)).filter((p) => p.name !== profile.name);
        const fields: DetailField[] = [
          { label: "Profile", value: profile.name },
          { label: "Server", value: safeHost(profile.apiUrl) },
          { label: "API URL", value: profile.apiUrl },
        ];
        if (account) {
          if (account.principalName) {
            fields.push({ label: "Signed in as", value: account.principalName });
          }
          fields.push({ label: "Role", value: account.role });
          if (account.team) fields.push({ label: "Team", value: account.team });
          if (account.expiresAt) {
            fields.push({ label: "Token expires", value: formatDateTime(account.expiresAt) });
          }
        } else if (accountError) {
          fields.push({ label: "Account", value: accountError, tone: "error" });
        }
        if (override) fields.push({ label: "Note", value: override, tone: "warn" });
        return view.detail({
          title: profile.name,
          fields,
          actions: override
            ? []
            : [
                { id: "new", title: "New profile", shortcut: "n" },
                ...(others.length > 0
                  ? [
                      {
                        id: "delete",
                        title: "Delete profile",
                        style: "destructive" as const,
                        shortcut: "x",
                        confirm: {
                          title: `Delete profile ${profile.name}?`,
                          body: `lewdev forgets this server and its saved token, and switches to ${
                            others[0]?.name ?? "another profile"
                          }. Sandboxes on the server aren't touched.`,
                          confirmLabel: "Delete profile",
                        },
                      },
                    ]
                  : []),
              ],
        });
      },
      onAction: {
        new: () => ({ navigate: { view: "new-profile" } }),
        delete: async () => {
          const profile = host.profile;
          if (!profile) return { toast: { message: "No profile is in use.", tone: "error" } };
          if (profileOverride(host.env)) {
            return { toast: { message: "Profiles can't change here.", tone: "error" } };
          }
          await deleteProfile(profile.name, host.env);
          const next = (await loadConfig(host.env)).profile;
          if (!next) return { toast: { message: `Deleted ${profile.name}.`, tone: "ok" } };
          return {
            toast: { message: `Deleted ${profile.name}. Switching to ${next}.`, tone: "ok" },
            switchProfile: next,
          };
        },
      },
    }),
    defineView<{ error: string | null }>({
      id: "new-profile",
      title: "New profile",
      placement: "page",
      initialState: { error: null },
      render: (_ctx, state) => {
        const override = profileOverride(host.env);
        if (override) {
          return view.message({
            title: "Profiles can't change here.",
            body: override,
            tone: "warn",
          });
        }
        return view.form({
          title: "New profile",
          fields: [
            {
              kind: "url",
              id: "apiUrl",
              label: "API URL",
              required: true,
              placeholder: "https://aerolvm.example.com",
            },
            {
              kind: "secret",
              id: "apiToken",
              label: "API token",
              required: true,
              placeholder: "sbx_…",
              help: "lewdev checks the token, saves it with your other profiles (never in logs) and switches to the new profile.",
            },
            {
              kind: "text",
              id: "name",
              label: "Profile name",
              placeholder: "optional; from the server's name, e.g. eu-west",
            },
          ],
          submit: { id: "create", title: "Add profile", style: "primary" },
          ...(state.error ? { error: state.error } : {}),
        });
      },
      onAction: {
        create: async (_ctx, _state, args) => {
          const values = formValues(args);
          try {
            if (profileOverride(host.env)) throw new Error("Profiles can't change here.");
            const existing = (await listProfiles(host.env)).map((p) => p.name);
            const input = newProfileInput(
              {
                name: text(values, "name"),
                apiUrl: text(values, "apiUrl"),
                apiToken: text(values, "apiToken"),
              },
              existing,
            );
            try {
              await host.probeServer({ apiUrl: input.apiUrl, apiToken: input.apiToken });
            } catch (error) {
              throw new Error(`Couldn't connect with that URL and token: ${describeError(error)}`);
            }
            await saveConfig({ apiUrl: input.apiUrl, apiToken: input.apiToken }, host.env, {
              profile: input.name,
              activate: false,
            });
            return {
              state: { error: null },
              toast: { message: `Added profile ${input.name}.`, tone: "ok" },
              switchProfile: input.name,
            };
          } catch (error) {
            return { state: formError(error) };
          }
        },
      },
    }),
  ];
}
