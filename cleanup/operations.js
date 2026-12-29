import { nativeEndpoints, deleteNativeEndpoints } from "./native.js";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { resolveT3Cli } from "./platform.js";
import {
  buildAutoRegistryFromDb,
  checkScope,
  cleanFamily,
  cleanOrphans,
  inspectWorktreesForThreads,
  removeDeletedScratch,
} from "./cleaner.js";
import { executeStep, planCleanup } from "./family.js";
import {
  defaultCleanupStateDir,
  spawnDetachedSelfDelete,
} from "./self-delete.js";
import { normalizeDbPath, sameDbPath, withDatabase } from "./sqlite.js";
import { dispatchT3Commands } from "./ws-rpc.js";

export function localConfig(env = process.env, homedir = os.homedir()) {
  const base = normalizeDbPath(env.T3CODE_HOME || join(homedir, ".t3"));
  const runtime = JSON.parse(readFileSync(join(base, "userdata", "server-runtime.json"), "utf8"));
  return {
    db: join(base, "userdata", "statev2.sqlite"),
    t3Url: runtime.origin,
    t3Cli: resolveT3Cli(env.T3CODE_CLI_PATH || "t3", { env, homedir }),
  };
}

function validateArguments(name, args) {
  const match = /^(schedule_)?(delete|archive)_(family|subsessions|orphans)$/.exec(name);
  if (!match && name !== "delete_native_sessions") throw new Error("Unknown cleanup operation");
  const scheduled = Boolean(match?.[1]);
  const scope = match?.[3];
  const canDelete = match?.[2] !== "archive";
  if (scheduled && scope !== "family") throw new Error("Unknown cleanup operation");
  const required = ["target_host", "db_path"];
  const types = { target_host: "string", db_path: "string", dry_run: "boolean" };
  if (scope !== "orphans") {
    required.push("thread_id");
    types.thread_id = "string";
    if (match) types.remote_receipts = "array";
  } else {
    types.verified_remote_orphan_thread_ids = "array";
    if (canDelete) types.clean_deleted_parent_residuals = "boolean";
  }
  if (canDelete) types.confirm_remove_git_worktrees = "boolean";
  if (scheduled) types.delay_ms = "integer";
  else {
    types.offline_confirmed = "boolean";
    if (scope === "family") types.keep_parent = "boolean";
    if (canDelete && match) types.archive_only = "boolean";
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Invalid arguments");
  for (const key of required) {
    if (typeof args[key] !== "string" || !args[key].trim()) {
      throw new Error(`Explicit ${key} is required; no session or machine is inferred`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(types, key)) throw new Error("Unknown or invalid arguments");
    if (types[key] === "integer") {
      if (!Number.isInteger(value) || value < 200 || value > 30000) {
        throw new Error(`${key} must be an integer between 200 and 30000`);
      }
    } else if (types[key] === "array" ? !Array.isArray(value) : typeof value !== types[key]) {
      throw new Error(`${key} must be a ${types[key]}`);
    }
  }
}

function areRemoteChildrenConfirmed(remoteChildren, remoteReceipts, action = "delete") {
  if (!Array.isArray(remoteChildren) || remoteChildren.length === 0) {
    return { confirmed: true, unconfirmed: [] };
  }
  const receipts = Array.isArray(remoteReceipts) ? remoteReceipts : [];
  const okStatuses =
    action === "archive"
      ? new Set(["archived", "already_archived", "already_deleted", "completed"])
      : new Set(["deleted", "already_deleted", "completed"]);

  const unconfirmed = [];
  for (const rc of remoteChildren) {
    const matched = receipts.some((r) => {
      if (!r) return false;
      const envMatch =
        r.environment_id === rc.environmentId ||
        r.environmentId === rc.environmentId ||
        r?.target?.environment_id === rc.environmentId;
      if (!envMatch || !okStatuses.has(r.status)) return false;

      if (
        r.thread_id === rc.threadId ||
        r.threadId === rc.threadId ||
        r.parentThreadId === rc.threadId
      ) {
        return true;
      }

      const wsc = r.workerSelfCleanup;
      if (
        wsc &&
        (wsc.thread_id === rc.threadId || wsc.threadId === rc.threadId) &&
        (wsc.status === "scheduled" || okStatuses.has(wsc.status))
      ) {
        return true;
      }
      return false;
    });
    if (!matched) {
      unconfirmed.push(rc);
    }
  }
  return { confirmed: unconfirmed.length === 0, unconfirmed };
}

export async function callTool(
  name,
  args = {},
  config = {},
  { dispatchFn = dispatchT3Commands, spawnSelfDeleteFn = spawnDetachedSelfDelete } = {}
) {
  const dbConfigPath = config.db ? normalizeDbPath(String(config.db)) : null;
  const allowOfflineWrites = Boolean(
    config.allowOfflineWrites ?? config.allow_offline_writes
  );
  const t3Url = config.t3Url ?? config.t3_url ?? null;
  const t3Cli = config.t3Cli ?? config.t3_cli ?? "t3";

  if (name === "plan_cross_device_cleanup") {
    let registry = args.registry;
    let anchorNodeId = args.anchor_node_id;
    let currentEnvId = args.current_environment_id;
    const currentThreadId = args.current_thread_id;

    if (!registry) {
      if (!dbConfigPath || !currentThreadId) {
        throw new Error(
          "plan_cross_device_cleanup requires either an explicit registry or a configured database + current_thread_id"
        );
      }
      const autoBuilt = buildAutoRegistryFromDb(
        dbConfigPath,
        currentThreadId,
        currentEnvId,
        { remoteTargets: args.remote_targets ?? null }
      );
      registry = autoBuilt.registry;
      anchorNodeId = anchorNodeId || autoBuilt.anchorNodeId;
      currentEnvId = currentEnvId || autoBuilt.currentEnvironmentId;
    }

    return planCleanup(
      registry,
      anchorNodeId,
      currentEnvId,
      currentThreadId,
      args.scope ?? "descendants_only",
      args.action ?? "delete"
    );
  }

  if (name === "execute_cleanup_step") {
    if (!dbConfigPath || !args?.worker_thread_id) {
      throw new Error("Configured database and exact worker_thread_id required");
    }
    const stepDryRun = args.dry_run === undefined ? true : args.dry_run;
    if (typeof stepDryRun !== "boolean") {
      throw new Error("dry_run must be a boolean");
    }
    for (const key of ["confirm_remove_git_worktrees", "self_cleanup_worker"]) {
      if (args[key] !== undefined && typeof args[key] !== "boolean") {
        throw new Error(`${key} must be a boolean`);
      }
    }
    return executeStep(
      args.plan,
      args.node_id,
      args.receipts,
      { db: dbConfigPath, t3Url, t3Cli, approvedScope: config.approvedScope },
      args.worker_thread_id,
      stepDryRun,
      {
        dispatchFn,
        confirmRemoveGitWorktrees: Boolean(args.confirm_remove_git_worktrees),
        selfCleanupWorker:
          args.self_cleanup_worker === undefined ? true : Boolean(args.self_cleanup_worker),
        spawnSelfDeleteFn,
      }
    );
  }

  const target = {
    hostname: os.hostname(),
    db_path: dbConfigPath,
    offline_writes_enabled: allowOfflineWrites,
    t3_url: t3Url,
    native_files: "delete_and_verify_per_endpoint",
    scratch_directories: "remove_exclusive_after_delete",
    worktrees: "confirm_before_remove_git_or_worktree",
  };

  if (dbConfigPath) {
    const identityFile = join(dirname(dbConfigPath), "environment-id");
    target.environment_id = existsSync(identityFile)
      ? readFileSync(identityFile, "utf8").trim()
      : null;
  }

  if (name === "inspect_target") {
    return target;
  }

  validateArguments(name, args);

  if (!dbConfigPath) {
    throw new Error("No database configured");
  }

  const suppliedPath = args.db_path;
  if (
    args.target_host !== target.hostname ||
    !isAbsolute(suppliedPath) ||
    !sameDbPath(suppliedPath, dbConfigPath)
  ) {
    throw new Error("Target mismatch: call inspect_target on the intended machine first");
  }

  const dryRun = args.dry_run === undefined ? true : args.dry_run;
  const confirmRemoveGitWorktrees = Boolean(args.confirm_remove_git_worktrees);

  if (name === "delete_native_sessions") {
    const endpoints = nativeEndpoints(dbConfigPath, [args.thread_id]);
    const wtReq = inspectWorktreesForThreads(dbConfigPath, [args.thread_id]).filter(
      (w) => w.requiresConfirmation
    );
    if (dryRun) {
      const prev = { target, status: "preview", endpoints };
      if (wtReq.length > 0) prev.worktreeConfirmationsRequired = wtReq;
      return prev;
    }
    const native = await deleteNativeEndpoints(endpoints, { dbPath: dbConfigPath });
    const scratchDirectories = removeDeletedScratch(dbConfigPath, [args.thread_id], {
      confirmRemoveGitWorktrees,
    });
    const scratchFailed = scratchDirectories.some((s) => s.status === "failed");
    return {
      target,
      status: native.complete && !scratchFailed ? "completed" : "incomplete_native",
      native,
      scratchDirectories,
    };
  }

  if (name === "schedule_delete_family" || name === "schedule_archive_family") {
    const schedAction = name === "schedule_archive_family" ? "archive" : "delete";
    if (!t3Url) {
      throw new Error(
        `${name} requires a running online T3 server`
      );
    }
    const preview = cleanFamily(args.thread_id, dbConfigPath, {
      dryRun: true,
      keepParent: false,
      action: schedAction,
    });
    if (!preview.parentSelected) {
      throw new Error(
        `Thread ${args.thread_id} was not found or is already ${schedAction}d`
      );
    }
    const delayMs = args.delay_ms ?? 1500;
    const subDir = schedAction === "archive" ? "self-archive" : "self-delete";
    if (dryRun) {
      return {
        target,
        ...preview,
        delay_ms: delayMs,
        receipt_dir: join(defaultCleanupStateDir(), subDir),
      };
    }

    checkScope(preview.approvalScope, config.approvedScope);
    const remoteCheck = areRemoteChildrenConfirmed(
      preview.remoteChildren,
      args.remote_receipts,
      schedAction
    );
    if (!remoteCheck.confirmed) {
      return {
        target,
        ...preview,
        status: "blocked_by_remote_descendants",
        reason:
          "Remote delegated descendants exist and must be verified cleaned on their owning environments before local family cleanup.",
        pendingRemoteChildren: remoteCheck.unconfirmed,
      };
    }

    const scheduled = spawnSelfDeleteFn({
      action: schedAction,
      target_host: args.target_host,
      db_path: dbConfigPath,
      thread_id: args.thread_id,
      delay_ms: delayMs,
      confirm_remove_git_worktrees: confirmRemoveGitWorktrees,
      remote_receipts: args.remote_receipts ?? [],
      config: { db: dbConfigPath, t3Url, t3Cli, approvedScope: preview.approvalScope },
    });
    return {
      target,
      ...preview,
      ...scheduled,
      status:
        schedAction === "archive"
          ? "scheduled_detached_archive"
          : "scheduled_detached_delete",
    };
  }

  if (
    !dryRun &&
    !t3Url &&
    !(allowOfflineWrites && args.offline_confirmed === true)
  ) {
    throw new Error(
      "Writes require --allow-offline-writes and offline_confirmed=true. Use the official T3 API for a running server."
    );
  }

  const action =
    name.startsWith("archive_") || args.archive_only === true ? "archive" : "delete";
  const isOrphans = name.endsWith("_orphans");
  const isSubsessions = name.endsWith("_subsessions");
  const result = isOrphans
    ? cleanOrphans(dbConfigPath, {
        dryRun: t3Url ? true : dryRun,
        action,
        verifiedRemoteOrphanThreadIds:
          args.verified_remote_orphan_thread_ids ?? [],
      })
    : cleanFamily(args.thread_id, dbConfigPath, {
        dryRun: t3Url ? true : dryRun,
        keepParent: isSubsessions
          ? true
          : args.keep_parent === undefined
            ? false
            : args.keep_parent,
        action,
      });

  if (!dryRun && t3Url && !isOrphans) checkScope(result.approvalScope, config.approvedScope);
  if (!dryRun && !isOrphans && result.remoteChildren?.length > 0) {
    const remoteCheck = areRemoteChildrenConfirmed(
      result.remoteChildren,
      args.remote_receipts,
      action
    );
    if (!remoteCheck.confirmed) {
      return {
        target,
        ...result,
        status: "blocked_by_remote_descendants",
        reason:
          "Remote delegated descendants exist and must be verified cleaned on their owning environments before local cleanup.",
        pendingRemoteChildren: remoteCheck.unconfirmed,
      };
    }
  }

  if (t3Url && !dryRun) {
    const items = result.orphans ?? result.children ?? [];
    const liveIds = items.map((r) => r.threadId);
    if (result.parentSelected) {
      liveIds.push(args.thread_id);
    }
    const previouslyDeletedIds = [
      ...(result.previouslyDeletedChildrenIds ?? []),
      ...(isOrphans && args.clean_deleted_parent_residuals === true
        ? (result.deletedOrphanParentIds ?? [])
        : []),
    ];
    const allCleanupIds = [...new Set([...liveIds, ...previouslyDeletedIds])];

    const nativePlan =
      action === "delete" ? nativeEndpoints(dbConfigPath, allCleanupIds) : [];
    const commands = [];
    for (const tid of liveIds) {
      commands.push(
        { type: "thread.stop", threadId: tid },
        { type: `thread.${action}`, threadId: tid }
      );
    }

    if (commands.length > 0) {
      try {
        await dispatchFn({
          cli: t3Cli,
          baseDir: dirname(dirname(dbConfigPath)),
          url: t3Url,
          commands,
        });
      } catch (err) {
        throw new Error(
          `T3 command failed; some earlier commands may have completed: ${String(
            err?.message || err
          ).slice(-1500)}`
        );
      }

      const col = action === "archive" ? "archived_at" : "deleted_at";
      withDatabase(dbConfigPath, { readOnly: true }, (db) => {
        const stmt = db.prepare(
          `SELECT ${col} AS state_val FROM orchestration_v2_projection_threads WHERE thread_id = ?`
        );
        for (const tid of liveIds) {
          const row = stmt.get(tid);
          if (!row || row.state_val == null) {
            throw new Error(`T3 did not confirm the requested state for ${tid}`);
          }
        }
      });
    }

    result.status = "completed_via_t3";
    if (action === "delete") {
      result.native = await deleteNativeEndpoints(nativePlan, {
        dbPath: dbConfigPath,
      });
      result.scratchDirectories = removeDeletedScratch(dbConfigPath, allCleanupIds, {
        confirmRemoveGitWorktrees,
        approvedDirectories: result.approvalScope?.directories,
      });
      const scratchFailed = result.scratchDirectories.some(
        (s) => s.status === "failed"
      );
      result.status =
        result.native.complete && !scratchFailed ? "completed" : "incomplete_native";
    }
    result.parentDeleted = Boolean(result.parentSelected) && action === "delete";
    result.parentArchived = Boolean(result.parentSelected) && action === "archive";
    for (const item of items) {
      delete item.dryRun;
    }
  }

  return { target, ...result };
}
