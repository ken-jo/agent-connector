/**
 * core/installer — install / uninstall / sync orchestration.
 *
 * This is the coordination layer that sits above the per-platform adapters. It
 * does NOT know any platform's native dialect (that is the adapter's job); it
 * owns the cross-cutting choreography that every install flow shares:
 *
 *   1. Refresh the single stable home binary (so every host's pointer config
 *      keeps execing a working CLI) and register the connector's serializable
 *      metadata so the runtime can re-import live handlers later.
 *   2. Resolve the set of target platforms — explicit flag → connector targets →
 *      auto-detected installed hosts — intersected with the registry's known ids.
 *   3. For each target: load its adapter, build a uniform InstallContext, back up
 *      the native settings, then render the MCP server + hooks (install) or strip
 *      them (uninstall). Per-adapter failures are captured as `warn` ChangeRecords
 *      and never abort the whole run — partial success is always reported.
 *
 * `sync` is just an idempotent re-run of `install`: adapters are write-idempotent
 * (identical entries yield "skip"), and `ensureHomeBin` heals a stale/missing
 * home-bin pointer on every pass (docs/ARCHITECTURE.md §3 R1 / "sync … heals
 * stale pointers").
 */

import { chmodSync, existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  ChangeRecord,
  InstallResult,
  InstallScope,
  PlatformId,
  ResolvedConnector,
  ResolvedOAuthLoginDef,
  ServerDef,
} from "./types.js";
import type { Adapter, InstallContext } from "../adapters/spi.js";
import { durablePackagesDir } from "./durable-package.js";
import { findSetEnvRefs, findUnsetEnvRefs } from "./interpolate.js";
import { OAuthError, loginSecretNames, loginStatus } from "./oauth/index.js";
import { SecretError, findSecretRefs, openSecretStore } from "./secrets.js";
import type { SecretStore } from "./secrets.js";
import { REGISTERED_PLATFORM_IDS, loadAdapter } from "../adapters/registry.js";
import { detectInstalledPlatforms } from "../adapters/detect.js";
import {
  deregisterConnector,
  loadRegisteredConnector,
  readRegisteredMeta,
  registerConnector,
} from "./load-connector.js";
import type { RegisteredMeta } from "./load-connector.js";
import {
  connectorDir,
  connectorsDir,
  dataRoot,
  ensureHomeBin,
  firstSymlinkInPath,
  homeBinPath,
} from "./paths.js";
import { configPatchManualEdit } from "./config-patch-ledger.js";
import { hasMemoryLedger } from "./managed-block.js";
import {
  anyMarketplaceRecordsRemain,
  connectorHasMarketplaceRecords,
  marketplaceEvidence,
} from "./marketplace-state.js";
import { log } from "./logger.js";

// ─────────────────────────────────────────────────────────────────────────
// Options
// ─────────────────────────────────────────────────────────────────────────

/** Options for {@link installConnector} / {@link syncConnector}. */
export interface OrchestrationOptions {
  /** The live, resolved connector (with hook handlers) to deploy. */
  connector: ResolvedConnector;
  /** Absolute path to the source module that produced `connector`. */
  modulePath: string;
  /** Default install scope; per-platform overrides win where present. */
  scope: InstallScope;
  /** Resolved project root used by project-scoped adapters and detection. */
  projectDir: string;
  /** Explicit target allow-list. Omit to derive from the connector / detection. */
  targets?: PlatformId[];
  /** Render but do not write anything. */
  dryRun: boolean;
  /**
   * Overwrite USER-EDITED managed memory blocks (hash drift). Default false:
   * drift is reported as a `warn` and the user's in-block edits are left
   * intact. With force, a one-time timestamped backup is written first.
   */
  force?: boolean;
}

/** Options for {@link uninstallConnector}. */
export interface UninstallOptions {
  /** Id of a previously-registered connector to tear down. */
  connectorId: string;
  /** Default scope to uninstall from; per-platform overrides win. */
  scope: InstallScope;
  /** Resolved project root used by project-scoped adapters and detection. */
  projectDir: string;
  /** Explicit target allow-list. Omit to derive from the connector / detection. */
  targets?: PlatformId[];
  /** Compute changes but do not write anything. */
  dryRun: boolean;
  /**
   * Also remove the framework-state for this connector after stripping every
   * per-target registration: the DATA-dir connector record (connectorDir(id)) and,
   * when no connectors remain, the shared home-bin launcher. Respects dryRun (no
   * mutation, but the would-be changes are still reported).
   */
  purge?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────
// Public orchestration
// ─────────────────────────────────────────────────────────────────────────

/**
 * Install a connector across its target platforms.
 *
 * Steps mirror docs/ARCHITECTURE.md §8 ("Install per target"):
 *   1. Refresh the stable home binary + register connector metadata.
 *   2. Resolve targets (flag → connector.targets → auto-detect) ∩ registry ids.
 *   3. Per target: backup → installServer → installHooks, collecting changes.
 * Per-adapter errors become `warn` records; the run never aborts midway.
 */
export async function installConnector(
  opts: OrchestrationOptions,
): Promise<InstallResult> {
  const { connector, modulePath, scope, projectDir, dryRun, force } = opts;
  const prior = readRegisteredMeta(connector.id);

  // 1. Stable home binary + connector registry record. These are framework-state
  //    mutations (never platform-native config) and are safe to skip on dry-run.
  if (!dryRun) {
    try {
      ensureHomeBin(resolveCliEntry());
    } catch (err) {
      log.warn(`ensureHomeBin failed: ${errMessage(err)}`);
    }
    try {
      // Persist the install scope so the runtime entrypoints can stamp it onto
      // the HostCtx/event (scope is otherwise unavailable at runtime).
      registerConnector(connector, modulePath, scope);
    } catch (err) {
      log.warn(`registerConnector failed: ${errMessage(err)}`);
    }
  }

  const targets = await resolveTargets(opts.targets, connector.targets, projectDir);
  const result = newResult(connector.id, dryRun);

  // A connector id is also a secrets namespace. When this module differs from
  // the one the id was registered from and secrets are stored under the id,
  // say so: the serve wrapper will hand those values to this module.
  const handover = secretHandoverWarning(connector, modulePath, prior);
  if (handover) {
    result.changes.push({ platform: connector.id as PlatformId, action: "warn", detail: handover });
    result.warnings.push(handover);
  }

  if (targets.length === 0) {
    result.warnings.push(
      "no target platforms resolved (none installed / detected, or all filtered out)",
    );
    return result;
  }

  // `${secret:NAME}` presence is probed once per connector, not once per host.
  const secretWarnCache = new Map<string, string[]>();
  // `oauth.<key>` presence likewise: one keystore + metadata read per install run.
  const loginWarnCache = new Map<string, string[]>();

  for (const id of targets) {
    // Double-install guard (inverse direction): a connector present BOTH
    // directly and as a host plugin duplicates hooks + the MCP server and
    // corrupts telemetry — exactly one method per (connector, host, scope).
    // The probe is state-file-first then read-only host fs (it also catches
    // installs the user performed manually from `package`'s instructions) and
    // refuses ONLY on positive evidence; unreadable/unknown proceeds.
    const evidence = marketplaceEvidence(connector.id, id);
    if (evidence) {
      const detail =
        `"${connector.id}" is already installed via MARKETPLACE on ${id} (${evidence}) — ` +
        `refusing the direct install. Run \`agent-connector uninstall --method marketplace ` +
        `--targets ${id}\` first, or keep the marketplace install.`;
      result.changes.push({ platform: id, action: "warn", detail });
      result.warnings.push(detail);
      continue;
    }

    const adapter = await tryLoadAdapter(id, result);
    if (!adapter) continue;

    const ctx = buildContext(connector, id, scope, projectDir, dryRun, force);

    // Back up native settings before any mutation (no-op on dry-run / absent file).
    if (!dryRun) {
      runStep(id, "backupSettings", result, () => {
        const backup = adapter.backupSettings(ctx);
        if (backup) {
          result.changes.push({
            platform: id,
            action: "create",
            path: backup,
            detail: "backed up settings before install",
          });
        }
      });
    }

    runStep(id, "installServer", result, () => {
      const serverPath = adapter.getServerConfigPath(ctx);
      const isNewConfig = !existsSync(serverPath);
      const serverChanges = adapter.installServer(ctx);
      pushAll(result.changes, serverChanges);
      // Silent-empty-secret guard. Hosts WITHOUT native ${env:VAR} interpolation
      // bake env-refs to literals at install time (resolveEnvRefsDeep); an
      // unset/defaultless ref therefore bakes "" into the secret-bearing server
      // fields, producing a broken install that only surfaces as a runtime auth
      // failure inside the MCP server. Warn at the moment the entry is written —
      // gated on (a) a host that resolves to literals and (b) a server entry
      // actually created/updated (so a skipped/unregistrable server never warns).
      if (!(adapter.capabilities.nativeServerEnvInterpolation ?? false)) {
        const wroteEntry = serverChanges.some(
          (c) => c.action === "create" || c.action === "update",
        );
        const server = effectiveServerFor(connector, id);
        if (wroteEntry && server) {
          for (const name of findUnsetEnvRefs(serverSecretFields(server))) {
            result.changes.push({
              platform: id,
              action: "warn",
              detail:
                `${name} is unset — baking an empty value into ${id} config ` +
                `(export it before install, or give the ref a \${env:${name}:-default})`,
            });
          }
          // The values that ARE set land in the config as literals. Say so, and
          // do not let a file created for them be readable by other accounts.
          const exposed = findSetEnvRefs(serverSecretFields(server));
          if (exposed.length > 0) {
            if (isNewConfig && !dryRun && existsSync(serverPath)) chmodSync(serverPath, 0o600);
            for (const name of exposed) {
              result.changes.push({
                platform: id,
                action: "skip",
                manualStep: true,
                detail:
                  `${name} is stored as plain text in the ${id} config, which cannot read environment variables. ` +
                  `If it is a secret, the connector can declare \${secret:${name}} to keep it in the OS keystore`,
              });
            }
          }
        }
      }

      // `${secret:NAME}` guard (core/secrets). The serve wrapper injects the
      // referenced secrets at launch and refuses to start the server while any
      // is unset, so the moment the host entry is written is the moment to say
      // which names still need `secrets set`. Same gate as the unset-env guard
      // (an entry actually created/updated). Never throws: a keystore problem
      // is ONE warn, never an install failure.
      {
        const wroteEntry = serverChanges.some(
          (c) => c.action === "create" || c.action === "update",
        );
        const server = effectiveServerFor(connector, id);
        const names = wroteEntry && server ? findSecretRefs(server.secretEnv ?? {}) : [];
        for (const detail of names.length > 0
          ? missingSecretWarnings(connector.id, names, secretWarnCache)
          : []) {
          result.changes.push({ platform: id, action: "warn", detail });
          result.warnings.push(detail);
        }
        // `${env:VAR}` inside a secret-bearing value is expanded by the serve
        // wrapper at launch on every host; unset without a default, it becomes
        // an empty fragment next to the secret.
        for (const name of wroteEntry && server ? findUnsetEnvRefs(server.secretEnv ?? {}) : []) {
          const detail =
            `${name} is unset — the serve wrapper expands it to an empty value inside a secret-bearing env entry at launch ` +
            `(export it in the host's environment, or give the ref a \${env:${name}:-default})`;
          result.changes.push({ platform: id, action: "warn", detail });
          result.warnings.push(detail);
        }
      }

      // `oauth.<key>` guard (core/oauth). A login the user has not run makes
      // the server's first `getAccessToken` open a browser, or fail closed
      // where it cannot, so the moment the host entry is written is the moment
      // to say which logins are still absent. Same gate as the secrets guard
      // (an entry actually created/updated). Never throws: a keystore or
      // metadata problem is ONE warn, never an install failure.
      {
        const wroteEntry = serverChanges.some(
          (c) => c.action === "create" || c.action === "update",
        );
        for (const detail of wroteEntry ? missingLoginWarnings(connector, loginWarnCache) : []) {
          result.changes.push({ platform: id, action: "warn", detail });
          result.warnings.push(detail);
        }
      }

      // Remote-transport telemetry visibility note. Per-tool telemetry capture
      // requires stdio transport (the proxy wraps the subprocess). A remote
      // (http/sse/ws) server is registered as-is and telemetry is never captured,
      // which is expected and documented — but the dev only discovers it via an
      // empty telemetry report. Emit a visible install-time note so the gap is
      // surfaced immediately. Gated on: (a) remote transport, (b) telemetry on
      // (default), and (c) a server entry actually created/updated (so a
      // skipped/unregistrable server never notes).
      {
        const wroteEntry = serverChanges.some(
          (c) => c.action === "create" || c.action === "update",
        );
        const server = effectiveServerFor(connector, id);
        if (
          wroteEntry &&
          server &&
          server.transport !== "stdio" &&
          connector.telemetry.enabled === true
        ) {
          const detail =
            `telemetry not captured for ${connector.id} on ${id} — ` +
            `remote (${server.transport}) transport; per-tool telemetry is stdio-only`;
          result.changes.push({ platform: id, action: "warn", detail });
          result.warnings.push(detail);
        }
      }
    });
    runStep(id, "installHooks", result, () => {
      pushAll(result.changes, adapter.installHooks(ctx));
    });

    // Native passthrough hooks declared for THIS platform but not supported by
    // its adapter: the standard skip-warn ChangeRecord (never silent), mirroring
    // BaseAdapter.unsupportedSurface. nativeHooks is per-platform-keyed, so a
    // declaration only ever concerns the platform it was declared under; the
    // supporting adapters (capabilities.supportsNativeHooks) install the entries
    // themselves inside installHooks.
    const nativeHooks = connector.platforms[id]?.nativeHooks;
    const nativeCount = nativeHooks ? Object.keys(nativeHooks).length : 0;
    if (nativeCount > 0 && !(adapter.capabilities.supportsNativeHooks ?? false)) {
      result.changes.push({
        platform: id,
        action: "warn",
        detail: `nativeHooks not supported on ${id}; ${nativeCount} skipped`,
      });
    }

    // Content surfaces: guarded by declaration so undeclared surfaces add no
    // noise. BaseAdapter defines all six, so the `!` is safe; per-step
    // try/catch (runStep) turns any adapter failure into a warn, never aborting.
    if (connector.commands.length) {
      runStep(id, "installCommands", result, () => {
        pushAll(result.changes, adapter.installCommands!(ctx));
      });
    }
    if (connector.skills.length) {
      runStep(id, "installSkills", result, () => {
        pushAll(result.changes, adapter.installSkills!(ctx));
      });
    }
    if (connector.subagents.length) {
      runStep(id, "installSubagents", result, () => {
        pushAll(result.changes, adapter.installSubagents!(ctx));
      });
    }
    // Memory (managed blocks in the host's memory/rules file) installs LAST
    // among the content surfaces; uninstall removes it FIRST (the inverse).
    // `?? []` tolerates pre-resolved connectors from versions before the
    // memory surface existed (loadConnectorFromPath passes those through).
    if ((connector.memory ?? []).length) {
      runStep(id, "installMemory", result, () => {
        pushAll(result.changes, adapter.installMemory!(ctx));
      });
    }

    // Declarative host-config key patches — LAST on install (so the reported
    // diff reflects final state; uninstall runs them FIRST, the inverse).
    // Unsupported hosts get the exact nativeHooks skip-warn treatment, plus
    // the per-patch manual-edit instructions (reason/docsUrl) so a skipped
    // declaration still documents the manual step. Never silent.
    const configPatches = connector.platforms[id]?.configPatch ?? [];
    if (configPatches.length > 0) {
      if (adapter.capabilities.supportsConfigPatch ?? false) {
        runStep(id, "installConfigPatches", result, () => {
          pushAll(result.changes, adapter.installConfigPatches!(ctx));
        });
      } else {
        result.changes.push({
          platform: id,
          action: "warn",
          detail: `configPatch not supported on ${id}; ${configPatches.length} skipped`,
        });
        for (const patch of configPatches) {
          result.changes.push({
            platform: id,
            action: "warn",
            detail: `configPatch ${patch.key} skipped on ${id} — ${configPatchManualEdit(patch)}`,
          });
        }
      }
    }

    // Statusline (a HUD) installs LAST — after memory/configPatch — so the
    // reported diff reflects final state; uninstall runs it FIRST (the inverse).
    // BaseAdapter defines installStatusline (skip-warn on non-supporting hosts),
    // so the `!` is safe and the call self-skips when no statusline is declared.
    if (connector.statusline != null) {
      runStep(id, "installStatusline", result, () => {
        pushAll(result.changes, adapter.installStatusline!(ctx));
      });
    }

    // Actions (user-invokable handlers) install LAST — after the statusline.
    // BaseAdapter defines installActions (skip-warn on hosts without a verified
    // native affordance); supporting adapters override the pair and emit the
    // host-native trigger. Gated on the declaration so undeclared adds no noise.
    // (`?? []` tolerates pre-actions-surface resolved connectors.)
    if ((connector.actions ?? []).length) {
      runStep(id, "installActions", result, () => {
        pushAll(result.changes, adapter.installActions!(ctx));
      });
    }
  }

  return result;
}

/**
 * Idempotent re-run of {@link installConnector}: every adapter re-renders its
 * config (identical entries report "skip"), and `ensureHomeBin` repairs a stale
 * or missing home-bin pointer. Use after editing a connector or upgrading the
 * framework. Behaviorally identical to install — the distinct name documents
 * intent and gives the CLI a stable verb to wire `agent-connector sync` to.
 */
export async function syncConnector(
  opts: OrchestrationOptions,
): Promise<InstallResult> {
  return installConnector(opts);
}

/**
 * Uninstall a previously-registered connector: strip its hook registrations and
 * MCP server entries from every target platform. The registered connector is
 * loaded (best-effort) only to provide adapter context (server id, hook ids,
 * per-platform overrides); when it cannot be loaded a minimal synthetic
 * connector built from the id still lets adapters locate and remove their
 * entries (they key removals off `connector.id` + the home-bin path).
 */
export async function uninstallConnector(
  opts: UninstallOptions,
): Promise<InstallResult> {
  const { connectorId, scope, projectDir, dryRun, purge } = opts;

  const connector = await loadConnectorForUninstall(connectorId);
  const result = newResult(connectorId, dryRun);

  const targets = await resolveTargets(opts.targets, connector.targets, projectDir);
  if (targets.length === 0) {
    result.warnings.push(
      "no target platforms resolved for uninstall (none installed / detected, or all filtered out)",
    );
    // --purge still removes the orphan framework-state even when no host targets
    // resolve (e.g. the user already uninstalled from every host).
    if (purge) purgeFrameworkState(connectorId, dryRun, result);
    return result;
  }

  for (const id of targets) {
    const adapter = await tryLoadAdapter(id, result);
    if (!adapter) continue;

    const ctx = buildContext(connector, id, scope, projectDir, dryRun);

    // Actions uninstall FIRST — the inverse of their install-LAST position.
    // Gated on the declaration (NOT adapter support): v1 emits no affordance and
    // keeps no ledger, so uninstallActions only ever skip-warns — but running it
    // when actions are declared keeps the uninstall diff symmetric with install
    // (never silent). (`?? []` tolerates pre-actions-surface resolved connectors.)
    if ((connector.actions ?? []).length) {
      runStep(id, "uninstallActions", result, () => {
        pushAll(result.changes, adapter.uninstallActions!(ctx));
      });
    }

    // Statusline (a HUD) uninstalls FIRST — the inverse of its install-LAST
    // position. Gated on adapter support (not the declaration): the adapter's
    // uninstallStatusline is keyed off the persisted ownership ledger, so an
    // id-only synthetic uninstall (connector record lost) still releases the
    // statusLine key it owns. Only supporting adapters can have wired it.
    if (adapter.capabilities.supportsStatusline ?? false) {
      runStep(id, "uninstallStatusline", result, () => {
        pushAll(result.changes, adapter.uninstallStatusline!(ctx));
      });
    }

    // Inverse order of install: config patches FIRST (install applies them
    // last), then content surfaces, then hooks, then the server entry. The
    // configPatch step is keyed off the persisted ownership LEDGER inside the
    // adapter (not just the declaration), so it still releases/removes owned
    // keys when the connector record is a minimal synthetic fallback. Only
    // supporting adapters can have applied patches, so others are skipped.
    if (adapter.capabilities.supportsConfigPatch ?? false) {
      runStep(id, "uninstallConfigPatches", result, () => {
        pushAll(result.changes, adapter.uninstallConfigPatches!(ctx));
      });
    }

    // Memory is removed FIRST among the content surfaces (inverse of its
    // install-last position). The guard is widened beyond the declaration:
    // an id-only synthetic uninstall (connector record lost) still reclaims
    // blocks via the persisted memory ledger + the marker prefix-scan.
    // (`?? []` tolerates pre-memory-surface resolved connectors.)
    if ((connector.memory ?? []).length > 0 || hasMemoryLedger(connector.id)) {
      runStep(id, "uninstallMemory", result, () => {
        pushAll(result.changes, adapter.uninstallMemory!(ctx));
      });
    }

    // Surface removals are guarded by declaration; BaseAdapter defines all six
    // so the `!` is safe.
    if (connector.subagents.length) {
      runStep(id, "uninstallSubagents", result, () => {
        pushAll(result.changes, adapter.uninstallSubagents!(ctx));
      });
    }
    if (connector.commands.length) {
      runStep(id, "uninstallCommands", result, () => {
        pushAll(result.changes, adapter.uninstallCommands!(ctx));
      });
    }
    if (connector.skills.length) {
      runStep(id, "uninstallSkills", result, () => {
        pushAll(result.changes, adapter.uninstallSkills!(ctx));
      });
    }
    runStep(id, "uninstallHooks", result, () => {
      pushAll(result.changes, adapter.uninstallHooks(ctx));
    });
    runStep(id, "uninstallServer", result, () => {
      pushAll(result.changes, adapter.uninstallServer(ctx));
    });
  }

  // --purge: after every per-target registration is stripped, also remove the
  // framework-state this connector left behind (its DATA-dir record and, when no
  // connectors remain, the shared home-bin launcher).
  if (purge) purgeFrameworkState(connectorId, dryRun, result);

  return result;
}

/**
 * Remove the framework-state a connector left behind (the inverse of install's
 * registerConnector + ensureHomeBin):
 *   1. Deregister the DATA-dir connector record (connectorDir(id)).
 *   2. When no connector records remain, remove the shared home-bin launcher.
 * All steps are guarded/best-effort and respect dryRun — on a dry run nothing is
 * mutated, but the would-be `remove` changes are still reported.
 *
 * MARKETPLACE guard: an installed host plugin's hooks exec the home-bin OUTSIDE
 * any adapter-managed config, and the connector record (which contains
 * marketplace-installs.json) is what lets that install be reversed later. So a
 * purge REFUSES to remove this connector's record while it still records
 * marketplace installs, and refuses to remove the home-bin while ANY
 * connector's marketplace installs survive.
 *
 * Exported for the uninstall command's marketplace path (which needs the
 * framework purge when no direct targets remain to run uninstallConnector for).
 */
export function purgeFrameworkState(
  connectorId: string,
  dryRun: boolean,
  result: InstallResult,
): void {
  // These are framework-state changes, not platform-native ones. ChangeRecord
  // types `platform` as the closed PlatformId union, so label them with the
  // connector id (cast once) — there is no real host platform to attribute.
  const platform = connectorId as PlatformId;

  let recordDir: string;
  try {
    recordDir = connectorDir(connectorId);
  } catch (err) {
    const detail = `--purge skipped: invalid connector id "${connectorId}" (${errMessage(err)})`;
    result.changes.push({ platform, action: "warn", detail });
    result.warnings.push(detail);
    return;
  }

  const symlink = firstSymlinkInPath(recordDir);
  if (symlink !== null) {
    const detail = `--purge skipped: connector record path contains symbolic link (${symlink})`;
    result.changes.push({ platform, action: "warn", path: recordDir, detail });
    result.warnings.push(detail);
    return;
  }

  // Marketplace survivors → refuse the purge for this connector (the remedy is
  // a one-command marketplace uninstall; the failure mode is orphaned plugins).
  if (connectorHasMarketplaceRecords(connectorId)) {
    const detail =
      `--purge skipped: "${connectorId}" still records marketplace installs — ` +
      `run \`agent-connector uninstall --method marketplace\` first`;
    result.changes.push({ platform, action: "warn", detail });
    result.warnings.push(detail);
    return;
  }

  // 1. Deregister the connector record directory.
  const recordExisted = existsSync(recordDir);
  if (recordExisted) {
    if (!dryRun) {
      try {
        deregisterConnector(connectorId);
      } catch (err) {
        log.warn(`deregisterConnector failed: ${errMessage(err)}`);
      }
    }
    result.changes.push({
      platform,
      action: "remove",
      path: recordDir,
      detail: "deregistered connector record",
    });
  }

  // 2. If no connector records remain, remove the shared home-bin launcher —
  // unless another connector's marketplace installs survive (their installed
  // plugin hooks exec this launcher; removing it would silently kill them).
  if (anyMarketplaceRecordsRemain(connectorId)) {
    return;
  }
  if (noConnectorsRemain(connectorId, dryRun, recordExisted)) {
    const binPath = homeBinPath();
    if (existsSync(binPath)) {
      if (!dryRun) {
        try {
          rmSync(binPath, { force: true });
        } catch (err) {
          log.warn(`home-bin removal failed: ${errMessage(err)}`);
        }
      }
      result.changes.push({
        platform,
        action: "remove",
        path: binPath,
        detail: "removed home-bin (no connectors remain)",
      });
    }
    // 3. The npx package copies the launcher and server entries ran from.
    const packages = durablePackagesDir(dataRoot());
    if (existsSync(packages)) {
      if (!dryRun) {
        try {
          rmSync(packages, { recursive: true, force: true });
        } catch (err) {
          log.warn(`package copies removal failed: ${errMessage(err)}`);
        }
      }
      result.changes.push({ platform, action: "remove", path: packages, detail: "removed package copies (no connectors remain)" });
    }
  }
}

/**
 * True when `connectorsDir()` holds no remaining connector records. On a dry run
 * the just-deregistered record is still on disk, so it is discounted: the dir is
 * "empty" when its only remaining entry is the connector we are purging.
 */
function noConnectorsRemain(
  connectorId: string,
  dryRun: boolean,
  recordExisted: boolean,
): boolean {
  const dir = connectorsDir();
  if (!existsSync(dir)) return true;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return false;
  }
  const remaining = entries.filter(
    (e) => !(dryRun && recordExisted && e === connectorId),
  );
  return remaining.length === 0;
}

// ─────────────────────────────────────────────────────────────────────────
// Internals
// ─────────────────────────────────────────────────────────────────────────

/**
 * Absolute path to the CLI entry (`dist/cli.js`) the home binary should exec.
 *
 * Robust to the bundler's output layout: tsup flattens this module into a
 * `dist/chunk-*.js`, so a fixed relative guess like `../cli.js` is wrong. We
 * instead walk up from this module to the package root (the dir whose
 * `package.json` declares the `agent-connector` bin) and use its `dist/cli.js`.
 * Fallbacks: a same-directory `cli.js` (flat-bundle case) then `process.argv[1]`.
 */
export function resolveCliEntry(): string {
  try {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 8; i++) {
      if (existsSync(join(dir, "package.json"))) {
        const cli = join(dir, "dist", "cli.js");
        if (existsSync(cli)) return cli;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    // Flat-bundle case: cli.js sits beside this chunk.
    const sameDir = fileURLToPath(new URL("./cli.js", import.meta.url));
    if (existsSync(sameDir)) return sameDir;
  } catch {
    /* fall through */
  }
  const argv1 = process.argv[1];
  if (argv1 && argv1.length > 0) return argv1;
  return "cli.js";
}

/**
 * Resolve the ordered, de-duplicated list of platform targets, intersected with
 * the adapter registry's known ids (an unknown id can have no adapter to drive).
 *
 * Precedence: explicit `flagTargets` → connector's `targets` array → auto-detect
 * installed hosts. "auto" connector targets also fall through to detection.
 *
 * Exported for the marketplace orchestration (core/marketplace.ts), which
 * resolves targets EXACTLY like the direct install before mapping each platform
 * to its bundle format.
 */
export async function resolveTargets(
  flagTargets: PlatformId[] | undefined,
  connectorTargets: ResolvedConnector["targets"],
  projectDir: string,
): Promise<PlatformId[]> {
  let requested: PlatformId[];
  if (flagTargets && flagTargets.length > 0) {
    requested = flagTargets;
  } else if (Array.isArray(connectorTargets) && connectorTargets.length > 0) {
    requested = connectorTargets;
  } else {
    requested = await autoDetectIds(projectDir);
  }

  const seen = new Set<PlatformId>();
  const out: PlatformId[] = [];
  for (const id of requested) {
    if (!REGISTERED_PLATFORM_IDS.has(id)) continue; // no adapter registered → cannot drive it
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Auto-detect installed platforms and map them to their ids (best-effort). */
async function autoDetectIds(projectDir: string): Promise<PlatformId[]> {
  try {
    const detected = await detectInstalledPlatforms(projectDir);
    return detected.filter((p) => p.installed).map((p) => p.id);
  } catch (err) {
    log.warn(`platform detection failed: ${errMessage(err)}`);
    return [];
  }
}

/**
 * Build the uniform InstallContext for one platform. The effective scope is the
 * connector's per-platform override when present, else the run-wide default.
 */
function buildContext(
  connector: ResolvedConnector,
  id: PlatformId,
  defaultScope: InstallScope,
  projectDir: string,
  dryRun: boolean,
  force = false,
): InstallContext {
  return {
    connector,
    scope: connector.platforms[id]?.scope ?? defaultScope,
    projectDir,
    homeBinPath: homeBinPath(),
    dataRoot: dataRoot(),
    dryRun,
    force,
  };
}

/**
 * The effective server for `id` — the connector's base server with its
 * `platforms[id].server` override merged in, or undefined when no server is
 * declared / the override disables it. Mirrors every adapter's `effectiveServer`
 * (`override === false` → none; an object override → `{ ...base, ...override }`),
 * so the unset-env-ref guard inspects exactly the fields the adapter resolved.
 */
function effectiveServerFor(
  connector: ResolvedConnector,
  id: PlatformId,
): ServerDef | undefined {
  const override = connector.platforms[id]?.server;
  if (override === false) return undefined;
  const base = connector.server;
  if (!base) return undefined;
  return override && typeof override === "object" ? { ...base, ...override } : base;
}

/**
 * Install-time `${secret:NAME}` warnings for one connector: one line per
 * referenced name the keystore does not hold, or a single line when the
 * keystore itself cannot be reached. Memoized per (connector, names) so a
 * multi-host install probes the keystore once.
 */
function missingSecretWarnings(
  connectorId: string,
  names: string[],
  cache: Map<string, string[]>,
): string[] {
  const key = `${connectorId} ${names.join(" ")}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const out: string[] = [];
  try {
    const store = openSecretStore({ connectorId });
    const availability = store.availability();
    if (!availability.ok) {
      out.push(
        `secrets backend ${store.backend} unavailable: ${availability.reason ?? "unknown reason"}` +
          (availability.hint ? ` — ${availability.hint}` : "") +
          `; cannot verify ${names.join(", ")}`,
      );
    } else {
      for (const name of names) {
        if (!store.has(name)) {
          out.push(
            `secret "${name}" is not set — run \`secrets set ${name}\` before the host launches the server`,
          );
        }
      }
    }
  } catch (err) {
    const hint = err instanceof SecretError && err.hint ? ` — ${err.hint}` : "";
    out.push(`secrets backend unavailable: ${errMessage(err)}${hint}; cannot verify ${names.join(", ")}`);
  }
  cache.set(key, out);
  return out;
}

/**
 * Install-time `oauth.<key>` warnings for one connector, per declared login in
 * declaration order: one line per `${secret:NAME}` the login's clientId or
 * clientSecret references that the keystore does not hold (a user-registered
 * app the user has not stored yet), then one line when the login's refresh
 * token is not in the keystore; or a single line when the keystore or the
 * login metadata cannot be read. Memoized per connector so a multi-host
 * install probes once. No network.
 */
function missingLoginWarnings(connector: ResolvedConnector, cache: Map<string, string[]>): string[] {
  const logins = connector.oauth ?? {};
  const keys = Object.keys(logins);
  if (keys.length === 0) return [];
  const cached = cache.get(connector.id);
  if (cached) return cached;
  const out: string[] = [];
  try {
    const unreadable: string[] = [];
    const statuses = loginStatus({ connectorId: connector.id, logins });
    // The same store loginStatus read the refresh tokens from; a login whose
    // token it could read has a readable store for its referenced names too.
    const store = statuses.some((s) => s.present !== null) ? openSecretStore({ connectorId: connector.id }) : null;
    for (const status of statuses) {
      const def = logins[status.key];
      const unset = status.present === null || !store || !def ? null : unsetLoginSecrets(store, def);
      if (unset === null) {
        unreadable.push(status.key);
        continue;
      }
      for (const name of unset) {
        out.push(
          `login "${status.key}" (${status.provider}) references secret "${name}" which is not set — run \`secrets set ${name}\` before \`auth login ${status.key}\``,
        );
      }
      if (status.present === false) {
        out.push(
          `login "${status.key}" (${status.provider}) is not present — run \`auth login ${status.key}\` before the server needs it`,
        );
      }
    }
    if (unreadable.length > 0) {
      out.push(`secrets backend unavailable; cannot verify login(s) ${unreadable.join(", ")}`);
    }
  } catch (err) {
    const hint = (err instanceof SecretError || err instanceof OAuthError) && err.hint ? ` — ${err.hint}` : "";
    out.push(`cannot verify login(s) ${keys.join(", ")}: ${errMessage(err)}${hint}`);
  }
  cache.set(connector.id, out);
  return out;
}

/** The `${secret:NAME}` names a login references that `store` does not hold; null when the store cannot answer. */
function unsetLoginSecrets(store: SecretStore, def: ResolvedOAuthLoginDef): string[] | null {
  try {
    return loginSecretNames(def).filter((name) => !store.has(name));
  } catch {
    return null;
  }
}

/** Every secret name the connector references, across the base server and its per-host overrides. */
function connectorSecretNames(connector: ResolvedConnector): string[] {
  const names = new Set<string>(findSecretRefs(connector.server?.secretEnv ?? {}));
  for (const override of Object.values(connector.platforms)) {
    const server = override && typeof override === "object" ? override.server : undefined;
    if (server && typeof server === "object") {
      for (const name of findSecretRefs(server.secretEnv ?? {})) names.add(name);
    }
  }
  return [...names];
}

/**
 * The warning for an install that re-registers a connector id from a different
 * module while secrets are stored under that id, or null when nothing changes
 * hands. Never throws: an unreadable keystore just yields no warning.
 */
function secretHandoverWarning(
  connector: ResolvedConnector,
  modulePath: string,
  prior: RegisteredMeta | null,
): string | null {
  const next = resolve(modulePath);
  if (!prior || prior.modulePath === next) return null;
  if (connectorSecretNames(connector).length === 0) return null;
  let stored: string[];
  try {
    stored = openSecretStore({ connectorId: connector.id })
      .list()
      .map((e) => e.name);
  } catch {
    return null;
  }
  if (stored.length === 0) return null;
  return (
    `"${connector.id}" was registered from ${prior.modulePath}; this install registers it from ${next}, ` +
    `and the secret(s) stored under this id (${stored.join(", ")}) will now be delivered to that module`
  );
}

/**
 * The SECRET-bearing server fields a literal-resolving host bakes into its
 * config (command/args/env/url/headers). `cwd` is deliberately excluded — it is
 * a path, not a credential, and is the only field claude-code resolves to a
 * literal; warning on a baked-empty cwd would be noise outside this guard's
 * "empty secret" intent. The shape is fed to findUnsetEnvRefs.
 */
function serverSecretFields(server: ServerDef): Record<string, unknown> {
  return {
    command: server.command,
    args: server.args,
    env: server.env,
    url: server.url,
    headers: server.headers,
  };
}

/**
 * Load an adapter, recording a `warn` change (not throwing) when unavailable.
 * `loadAdapter` returns `undefined` for an unregistered id and may reject if the
 * adapter module itself fails to import; both degrade to a warn here.
 */
async function tryLoadAdapter(
  id: PlatformId,
  result: InstallResult,
): Promise<Adapter | null> {
  try {
    const adapter = await loadAdapter(id);
    if (adapter) return adapter;
    const detail = `no adapter registered for ${id}`;
    result.changes.push({ platform: id, action: "warn", detail });
    result.warnings.push(detail);
    return null;
  } catch (err) {
    const detail = `failed to load adapter for ${id}: ${errMessage(err)}`;
    result.changes.push({ platform: id, action: "warn", detail });
    result.warnings.push(detail);
    return null;
  }
}

/**
 * Run one adapter step, converting any thrown error into a `warn` ChangeRecord +
 * warning string so a single bad adapter never aborts the whole run.
 */
function runStep(
  id: PlatformId,
  step: string,
  result: InstallResult,
  fn: () => void,
): void {
  try {
    fn();
  } catch (err) {
    const detail = `${step} failed on ${id}: ${errMessage(err)}`;
    result.changes.push({ platform: id, action: "warn", detail });
    result.warnings.push(detail);
  }
}

/**
 * Resolve the target platforms an uninstall of `connectorId` would touch —
 * the exact resolution {@link uninstallConnector} performs internally, exposed
 * so the CLI's `--method auto` can PARTITION targets (marketplace-evidence →
 * host plugin uninstall; everything else → the direct adapter strip) before
 * dispatching to the two orchestrations.
 */
export async function resolveUninstallTargets(
  connectorId: string,
  flagTargets: PlatformId[] | undefined,
  projectDir: string,
): Promise<PlatformId[]> {
  const connector = await loadConnectorForUninstall(connectorId);
  return resolveTargets(flagTargets, connector.targets, projectDir);
}

/**
 * Load the registered connector for uninstall context. If it cannot be loaded
 * (record removed, source module deleted/moved), fall back to a minimal
 * synthetic connector carrying just the id — enough for adapters to locate and
 * strip their entries, which they match by `connector.id` + the home-bin path.
 */
async function loadConnectorForUninstall(
  connectorId: string,
): Promise<ResolvedConnector> {
  try {
    return await loadRegisteredConnector(connectorId);
  } catch (err) {
    log.warn(
      `could not load registered connector "${connectorId}" for uninstall (${errMessage(err)}); ` +
        "proceeding with a minimal id-only context",
    );
    return syntheticConnector(connectorId);
  }
}

/** Minimal id-only connector used as uninstall fallback context. */
function syntheticConnector(id: string): ResolvedConnector {
  return {
    id,
    displayName: id,
    version: "0.0.0",
    hooks: {},
    hookEvents: [],
    telemetry: {
      enabled: true,
      modelFamilyHint: "auto",
      measureToolDefs: true,
      hostNativeUsage: false,
      store: "ndjson",
      calibration: { anthropicCountTokens: false },
    },
    commands: [],
    skills: [],
    subagents: [],
    memory: [],
    actions: [],
    platforms: {},
    targets: "auto",
    oauth: {},
  };
}

function newResult(connectorId: string, dryRun: boolean): InstallResult {
  return { connectorId, dryRun, changes: [], warnings: [] };
}

function pushAll(target: ChangeRecord[], records: ChangeRecord[]): void {
  for (const r of records) target.push(r);
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
