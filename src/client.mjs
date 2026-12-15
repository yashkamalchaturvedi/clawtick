// The 1Claw layer: build a client from the private credential file, resolve
// the vault, and read the one secret this agent is allowed to read.
//
// The agent authenticates with its own `ocv_` key, which the SDK exchanges for
// a short-lived JWT. A read-only policy on `clawtick/*` means a stolen copy of
// this machine's state can read one price-feed key and nothing else — it
// cannot write, cannot delete, and cannot see the rest of the vault.

import { createClient } from "@1claw/sdk";
import { loadConfig, loadCredentials, saveConfig, CREDS_FILE } from "./config.mjs";
import { ClawtickError } from "./errors.mjs";

export { ClawtickError } from "./errors.mjs";

/** Build a client, or fail with instructions if the agent is not paired yet. */
export function getContext() {
  const config = loadConfig();
  const creds = loadCredentials();
  if (!creds) {
    throw new ClawtickError(
      `no 1Claw agent credentials found.\n\n` +
        `      Run "clawtick pair" to store this machine's agent key,\n` +
        `      or set ONECLAW_AGENT_ID and ONECLAW_AGENT_API_KEY.\n` +
        `      Looked in: ${CREDS_FILE}`,
      401,
    );
  }
  const client = createClient({
    baseUrl: config.base_url,
    agentId: creds.agent_id,
    apiKey: creds.api_key,
  });
  return { client, config, creds };
}

/** Fail with a readable message instead of a raw API envelope. */
export function unwrap(response, what) {
  if (response?.error) {
    const err = response.error;
    const kind = err.type ?? err.code ?? "";
    const text = `${kind} ${err.message ?? ""}`;
    const denied = /auth|forbidden|permission|policy|denied/i.test(text);
    const missing = /not found|no such/i.test(text);
    const extra = denied
      ? `\n\n      This agent's policy may not cover that path or permission.\n` +
        `      Check it with "clawtick doctor".`
      : "";
    throw new ClawtickError(
      `${what} failed: ${err.message ?? kind ?? "unknown error"}${extra}`,
      denied ? 403 : missing ? 404 : 502,
    );
  }
  return response?.data;
}

/** Which vault to work in: config, else the one named `default`, else the first. */
export async function resolveVault({ client, config }) {
  if (config.vault_id) return { id: config.vault_id, name: config.vault_name ?? "?" };
  const data = unwrap(await client.vault.list(), "listing vaults");
  const vaults = data?.vaults ?? [];
  if (vaults.length === 0) {
    throw new ClawtickError("this agent cannot open any vault yet. Grant it access in the 1Claw dashboard.", 403);
  }
  const chosen = vaults.find((v) => v.name === config.vault_name) ?? vaults[0];
  saveConfig({ vault_id: chosen.id, vault_name: chosen.name });
  return { id: chosen.id, name: chosen.name };
}

/**
 * Read the price-feed key out of the vault.
 *
 * Deliberately not cached across process lifetimes and not written anywhere.
 * Within one process it is held for `ttlMs` so a check of twelve watches does
 * not make twelve vault reads; `forget()` drops it.
 */
export function keyReader(ctx, { ttlMs = 5 * 60_000 } = {}) {
  let cached = null; // { value, expires }
  let calls = 0;

  return {
    get callCount() {
      return calls;
    },
    forget() {
      cached = null;
    },
    async read({ reason = "clawtick: price check" } = {}) {
      if (cached && cached.expires > Date.now()) return cached.value;
      const vault = await resolveVault(ctx);
      calls += 1;
      const res = await ctx.client.secrets.get(vault.id, ctx.config.secret_path, { reason });
      const status = res?.meta?.status ?? null;
      if (res?.data?.value) {
        cached = { value: res.data.value, expires: Date.now() + ttlMs };
        return cached.value;
      }
      const hint =
        status === 403
          ? `the agent's policy does not allow read on "${ctx.config.secret_path}".`
          : status === 404
            ? `there is no secret at "${ctx.config.secret_path}" in vault ${vault.name}.`
            : (res?.error?.message ?? "unknown error");
      throw new ClawtickError(`1Claw refused the price-feed key (HTTP ${status ?? "n/a"}): ${hint}`, status ?? 502);
    },
  };
}

/** Non-sensitive health summary for `doctor` and the dashboard badge. */
export async function health(ctx) {
  const out = {
    baseUrl: ctx.config.base_url,
    agent: { id: ctx.creds.agent_id, source: ctx.creds.source, authenticated: false, name: null, active: null },
    vault: null,
    secretPath: ctx.config.secret_path,
    keyReadable: false,
    keyShape: null,
    policies: null,
    detail: "",
    checkedAt: new Date().toISOString(),
  };

  try {
    const self = await ctx.client.agents.getSelf();
    if (self?.error) {
      out.detail = `agent authentication failed: ${self.error.message ?? "unknown error"}`;
      return out;
    }
    out.agent.authenticated = true;
    out.agent.name = self?.data?.name ?? null;
    out.agent.active = self?.data?.is_active ?? null;
  } catch (err) {
    out.detail = `could not reach 1Claw at ${ctx.config.base_url}: ${err?.message ?? err}`;
    return out;
  }

  try {
    out.vault = await resolveVault(ctx);
  } catch (err) {
    out.detail = err?.message ?? String(err);
    return out;
  }

  try {
    const grants = await ctx.client.access.listGrants(out.vault.id);
    out.policies = grants?.error
      ? { error: grants.error.message ?? "not visible to an agent token" }
      : (grants.data?.policies ?? [])
          .filter((p) => p.principal_id === ctx.creds.agent_id)
          .map((p) => ({ pattern: p.secret_path_pattern, permissions: p.permissions, effect: p.effect ?? "allow" }));
  } catch {
    out.policies = { error: "not visible to an agent token" };
  }

  try {
    const value = await keyReader(ctx).read({ reason: "clawtick doctor: verify the agent can read the price-feed key" });
    out.keyReadable = true;
    // The shape, never the value: enough to spot a pasted-wrong key.
    out.keyShape = { length: value.length, looksLikeUuid: /^[0-9a-f-]{36}$/i.test(value.trim()) };
    out.detail = "agent authenticated; price-feed key retrieved (value withheld).";
  } catch (err) {
    out.detail = err?.message ?? String(err);
  }
  return out;
}
