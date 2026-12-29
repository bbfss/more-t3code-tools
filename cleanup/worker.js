import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { removeDeletedScratch } from "./cleaner.js";
import { callTool, localConfig } from "./operations.js";
import { runDetachedScratchReaper, runDetachedWorker } from "./self-delete.js";

const [operation, jobPath] = process.argv.slice(2);
const background = operation === "--detached-worker" || operation === "--reap-scratch";

async function run() {
  if (background) {
    if (!jobPath || !isAbsolute(jobPath)) throw new Error("missing_job_path");
    if (operation === "--reap-scratch") {
      return runDetachedScratchReaper(jobPath, (path, job) => {
        const approved = job.deferredScope?.find(d => d.path === path);
        if (!job.dbPath || !approved) return { retained: true, error: "retained_changed_scope" };
        const result = removeDeletedScratch(job.dbPath, [approved.threadId], {
          scheduleDeferredReap: false, approvedDirectories: [approved],
          confirmRemoveGitWorktrees: approved.requiresConfirmation,
        }).find(d => d.path === path);
        if (result?.status === "failed") return { error: result.reason };
        return { retained: true, error: result?.status ?? "retained_changed_scope" };
      });
    }
    return runDetachedWorker(
      jobPath,
      (args, config, action) => callTool(action + "_family", args, config),
      { sweepExtraScratchFn: removeDeletedScratch }
    );
  }

  // A delegated helper may inspect and preview, then execute its assigned plan step.
  // Only the coordinator schedules the bound session for deletion.
  const operations = ["inspect_target", "schedule_delete_family", "execute_cleanup_step",
    "plan_cross_device_cleanup", "delete_subsessions"];
  if (!operations.includes(operation)) {
    throw new Error("unknown_worker_operation");
  }
  const { approved_scope, ...args } = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, ""));
  if (operation === "schedule_delete_family" && args.dry_run === false) {
    throw new Error("preview_required");
  }
  const binding = {
    execute_cleanup_step: args.worker_thread_id,
    plan_cross_device_cleanup: args.current_thread_id,
    delete_subsessions: args.thread_id,
  };
  if (Object.hasOwn(binding, operation) &&
      (!process.env.T3CODE_THREAD_ID || process.env.T3CODE_THREAD_ID !== binding[operation])) {
    throw new Error("worker_thread_mismatch");
  }
  if (operation === "execute_cleanup_step" &&
      !args.plan?.steps?.some(s => s.node_id === args.node_id && s.phase === "remote")) {
    throw new Error("remote_step_required");
  }
  if (args.dry_run === false && !approved_scope) throw new Error("preview_required");
  return callTool(operation, args, { ...localConfig(), approvedScope: approved_scope });
}

try {
  const result = await run();
  if (!background) process.stdout.write(JSON.stringify(result) + "\n");
} catch (error) {
  if (!background) {
    process.stdout.write(JSON.stringify({ status: "failed", reason: error.message }) + "\n");
  }
  process.exitCode = 1;
}
