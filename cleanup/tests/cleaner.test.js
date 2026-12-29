import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { callTool } from "../operations.js";
import { normalizeDbPath, withDatabase } from "../sqlite.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliJs = join(__dirname, "..", "worker.js");

function createFixture() {
  const root = mkdtempSync(join(os.tmpdir(), "t3-cleaner-test-"));
  const db = normalizeDbPath(join(root, "test.sqlite"));
  const artifact = join(root, "scratch", "important.txt");
  mkdirSync(dirname(artifact), { recursive: true });
  writeFileSync(artifact, "keep", "utf8");

  const config = { db, allowOfflineWrites: true };
  const args = { target_host: os.hostname(), db_path: db };

  writeFileSync(db, "");
  withDatabase(db, { readOnly: false }, (conn) => {
    conn.exec(`
      CREATE TABLE orchestration_v2_projection_threads(
        thread_id TEXT PRIMARY KEY,
        title TEXT,
        default_provider TEXT,
        created_at TEXT,
        updated_at TEXT,
        archived_at TEXT,
        deleted_at TEXT,
        payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_subagents(
        thread_id TEXT,
        child_thread_id TEXT
      );
      CREATE TABLE orchestration_events(
        event_id TEXT,
        aggregate_kind TEXT,
        stream_id TEXT,
        stream_version INTEGER,
        event_type TEXT,
        occurred_at TEXT,
        command_id TEXT,
        actor_kind TEXT,
        payload_json TEXT,
        metadata_json TEXT,
        application_event_version INTEGER
      );
    `);
    const ins = conn.prepare(
      "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, 'codex', 'now', 'now', NULL, NULL, ?)"
    );
    for (const [tid, parent] of [
      ["parent", null],
      ["child", "parent"],
      ["grandchild", "child"],
      ["unrelated", null],
    ]) {
      const payload = { worktreePath: dirname(artifact) };
      if (parent) {
        payload.lineage = { parentThreadId: parent };
      }
      ins.run(tid, tid, JSON.stringify(payload));
    }
  });

  const deleted = () =>
    withDatabase(db, { readOnly: true }, (conn) =>
      conn
        .prepare(
          "SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NOT NULL ORDER BY thread_id"
        )
        .all()
        .map((r) => r.thread_id)
    );

  const cleanup = () => rmSync(root, { recursive: true, force: true });
  return { root, db, artifact, config, args, deleted, cleanup };
}

test("default preview preserves everything", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  const result = await callTool(
    "delete_family",
    { ...f.args, thread_id: "parent" },
    f.config
  );
  assert.equal(result.status, "preview");
  assert.equal(result.parentDeleted, false);
  assert.deepEqual(
    result.children.map((x) => x.threadId),
    ["grandchild", "child"]
  );
  assert.deepEqual(f.deleted(), []);
});

test("a deleted intermediary still leads to live descendants in previews and plans", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);
  withDatabase(f.db, { readOnly: false }, (db) => {
    db.exec("UPDATE orchestration_v2_projection_threads SET deleted_at='gone' WHERE thread_id='child'");
  });
  for (const operation of ["delete_family", "delete_subsessions"]) {
    const preview = await callTool(operation, { ...f.args, thread_id: "parent" }, f.config);
    assert.deepEqual(preview.children.map(child => child.threadId), ["grandchild"]);
    assert.deepEqual(preview.previouslyDeletedChildrenIds, ["child"]);
    assert.equal(preview.parentSelected, operation === "delete_family");
  }
  const plan = await callTool("plan_cross_device_cleanup", {
    current_environment_id: "local", current_thread_id: "parent",
  }, f.config);
  assert.deepEqual(plan.steps.map(step => step.thread_id), ["grandchild", "child"]);
  assert.deepEqual(f.deleted(), ["child"]);
});

test("missing id never selects recent session", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  await assert.rejects(() => callTool("delete_family", f.args, f.config), /Explicit thread_id/);
  assert.deepEqual(f.deleted(), []);
});

test("wrong machine or database is rejected", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  for (const bad of [
    { ...f.args, target_host: "other-machine" },
    { ...f.args, db_path: join(f.root, "other.sqlite") },
  ]) {
    await assert.rejects(
      () =>
        callTool(
          "delete_orphans",
          { ...bad, dry_run: false, offline_confirmed: true },
          f.config
        ),
      /Target mismatch/
    );
  }
  assert.deepEqual(f.deleted(), []);
});

test("write requires both offline gates", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  for (const [enabled, confirmed] of [
    [false, true],
    [true, false],
  ]) {
    f.config.allowOfflineWrites = enabled;
    await assert.rejects(
      () =>
        callTool(
          "delete_family",
          {
            ...f.args,
            thread_id: "parent",
            dry_run: false,
            offline_confirmed: confirmed,
          },
          f.config
        ),
      /Writes require --allow-offline-writes/
    );
  }
  assert.deepEqual(f.deleted(), []);
});

test("descendants only and files preserved", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  const result = await callTool(
    "delete_subsessions",
    { ...f.args, thread_id: "parent", dry_run: false, offline_confirmed: true },
    f.config
  );
  assert.equal(result.parentDeleted, false);
  assert.deepEqual(f.deleted(), ["child", "grandchild"]);
  assert.equal(readFileSync(f.artifact, "utf8"), "keep");
});

test("orphan cleanup includes grandchildren", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  withDatabase(f.db, { readOnly: false }, (conn) => {
    conn.exec(
      "UPDATE orchestration_v2_projection_threads SET deleted_at='before' WHERE thread_id='parent'"
    );
  });
  const result = await callTool(
    "delete_orphans",
    { ...f.args, dry_run: false, offline_confirmed: true },
    f.config
  );
  assert.equal(result.count, 2);
  assert.deepEqual(f.deleted(), ["child", "grandchild", "parent"]);
});

test("archive preserves files and deleted state", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  withDatabase(f.db, { readOnly: false }, (conn) => {
    conn.exec(
      "UPDATE orchestration_v2_projection_threads SET deleted_at='before' WHERE thread_id='parent'"
    );
  });
  await callTool(
    "delete_orphans",
    {
      ...f.args,
      dry_run: false,
      offline_confirmed: true,
      archive_only: true,
    },
    f.config
  );
  assert.deepEqual(f.deleted(), ["parent"]);
  assert.equal(readFileSync(f.artifact, "utf8"), "keep");
  const archivedCount = withDatabase(f.db, { readOnly: true }, (conn) =>
    Number(
      conn
        .prepare(
          "SELECT count(*) AS c FROM orchestration_v2_projection_threads WHERE archived_at IS NOT NULL"
        )
        .get().c
    )
  );
  assert.equal(archivedCount, 2);
});

test("failed event insert rolls back projection", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  withDatabase(f.db, { readOnly: false }, (conn) => {
    conn.exec("DROP TABLE orchestration_events");
  });
  await assert.rejects(() =>
    callTool(
      "delete_subsessions",
      { ...f.args, thread_id: "parent", dry_run: false, offline_confirmed: true },
      f.config
    )
  );
  assert.deepEqual(f.deleted(), []);
});

test("non-boolean dry_run rejected", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  await assert.rejects(
    () =>
      callTool(
        "delete_family",
        { ...f.args, thread_id: "parent", dry_run: "false" },
        f.config
      ),
    /dry_run must be a boolean/
  );
});

test("internal worker reads a UTF-8 preview from its local T3 home without a global CLI", (t) => {
  const f = createFixture();
  t.after(f.cleanup);
  const data = join(f.root, "userdata");
  mkdirSync(data);
  withDatabase(f.db, { readOnly: false }, (conn) => {
    conn.exec("UPDATE orchestration_v2_projection_threads SET title='中文子会话' WHERE thread_id='child'");
  });
  writeFileSync(join(data, "statev2.sqlite"), readFileSync(f.db));
  writeFileSync(join(data, "server-runtime.json"), JSON.stringify({origin:"http://127.0.0.1:1"}));
  writeFileSync(join(data, "environment-id"), "sample-home");
  const invoke = (op, args) => spawnSync(process.execPath, [cliJs, op], {
    input: JSON.stringify(args), encoding: "utf8", windowsHide: true,
    env: { ...process.env, PATH: "", T3CODE_HOME: f.root, T3CODE_THREAD_ID: "worker" },
  });
  const target = JSON.parse(invoke("inspect_target", {}).stdout);
  assert.equal(target.environment_id, "sample-home");
  const args = { target_host: target.hostname, db_path: target.db_path, thread_id: "parent" };
  const preview = invoke("schedule_delete_family", args);
  assert.equal(preview.status, 0, preview.stdout);
  assert.deepEqual(JSON.parse(preview.stdout).children.map(x => x.title), ["grandchild", "中文子会话"]);
  assert.notEqual(invoke("schedule_delete_family", { ...args, dry_run: false }).status, 0);
  assert.notEqual(invoke("delete_family", { ...args, dry_run: false }).status, 0);
  assert.notEqual(invoke("execute_cleanup_step", {worker_thread_id:"different", dry_run:false}).status, 0);
  assert.notEqual(invoke("delete_subsessions", args).status, 0);
  assert.notEqual(invoke("plan_cross_device_cleanup", {current_thread_id:"different"}).status, 0);
  assert.equal(JSON.parse(invoke("execute_cleanup_step", {
    worker_thread_id: "worker", plan: { steps: [{node_id:"own", phase:"local"}] }, node_id:"own",
  }).stdout).reason, "remote_step_required");
  const remote = {
    worker_thread_id: "worker", node_id: "remote", receipts: [],
    plan: {
      scope: "descendants_only", order: "remote_then_local", protected: [],
      steps: [{node_id:"remote",phase:"remote",environment_id:"sample-home",thread_id:"parent",depends_on:[]}],
    },
  };
  const step = JSON.parse(invoke("execute_cleanup_step", remote).stdout);
  assert.equal(step.status, "ready");
  assert.deepEqual(step.approvalScope.threadIds, ["child", "grandchild", "parent"]);
  const exec = { ...remote, dry_run: false };
  assert.equal(JSON.parse(invoke("execute_cleanup_step", exec).stdout).reason, "preview_required");
  withDatabase(target.db_path, { readOnly: false }, conn => {
    conn.prepare("INSERT INTO orchestration_v2_projection_threads(thread_id,payload_json) VALUES ('later',?)")
      .run(JSON.stringify({ lineage: { parentThreadId: "child" } }));
  });
  assert.equal(JSON.parse(invoke("execute_cleanup_step", {
    ...exec, approved_scope: step.approvalScope,
  }).stdout).reason, "family_changed");
  assert.equal(JSON.parse(invoke("schedule_delete_family", args).stdout).parentSelected, true);
});

test("delete_family defaults to keep_parent=false while cross-device remote delegated threads are never misclassified as local orphans", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  writeFileSync(join(dirname(f.db), "environment-id"), "env-mac-local\n", "utf8");
  withDatabase(f.db, { readOnly: false }, (conn) => {
    const ins = conn.prepare(
      "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, 'codex', 'now', 'now', NULL, NULL, ?)"
    );
    ins.run(
      "remote-delegated-child",
      "Remote Delegated Child",
      JSON.stringify({
        lineage: { parentThreadId: null },
        delegatedFrom: {
          environmentId: "env-vps-remote",
          threadId: "remote-parent-id",
        },
      })
    );
    ins.run(
      "local-delegated-orphan",
      "Local Delegated Orphan",
      JSON.stringify({
        lineage: { parentThreadId: null },
        delegatedFrom: {
          environmentId: "env-mac-local",
          threadId: "missing-local-parent",
        },
      })
    );
  });

  const orphanPreview = await callTool("delete_orphans", f.args, f.config);
  assert.deepEqual(
    orphanPreview.orphans.map((o) => o.threadId),
    ["local-delegated-orphan"]
  );

  const famRes = await callTool(
    "delete_family",
    { ...f.args, thread_id: "parent", dry_run: false, offline_confirmed: true },
    f.config
  );
  assert.equal(famRes.parentDeleted, true);
  assert.deepEqual(f.deleted(), ["child", "grandchild", "parent"]);
});

test("v1.9.3 cross-device orphan candidates, subagent child linkage, verified inbound orphans, and remote_targets plan", async (t) => {
  const f = createFixture();
  t.after(f.cleanup);

  writeFileSync(join(dirname(f.db), "environment-id"), "env-mac-local\n", "utf8");
  withDatabase(f.db, { readOnly: false }, (conn) => {
    conn.exec("ALTER TABLE orchestration_v2_projection_subagents ADD COLUMN payload_json TEXT;");
    const ins = conn.prepare(
      "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, 'codex', 'now', 'now', NULL, ?, ?)"
    );
    ins.run("coord-mac", "Coordinator", null, JSON.stringify({ lineage: { parentThreadId: null } }));
    ins.run("deleted-parent-tr", "购买目标服务并检查土耳其地区", "2026-11-13T00:00:00Z", JSON.stringify({ lineage: { parentThreadId: null } }));
    ins.run("local-subagent-orphan", "Local Subagent Child", null, JSON.stringify({ lineage: { parentThreadId: null } }));
    conn
      .prepare("INSERT INTO orchestration_v2_projection_subagents (thread_id, child_thread_id, payload_json) VALUES (?, ?, ?)")
      .run("deleted-parent-tr", "local-subagent-orphan", "{}");
    for (const [envId, remTid] of [
      ["env-win-remote", "win-child-1"],
      ["env-vps-remote", "vps-child-1"],
    ]) {
      conn
        .prepare("INSERT INTO orchestration_v2_projection_subagents (thread_id, child_thread_id, payload_json) VALUES (?, NULL, ?)")
        .run("deleted-parent-tr", JSON.stringify({ remoteChild: { environmentId: envId, threadId: remTid } }));
    }
    ins.run(
      "inbound-alive-remote",
      "Inbound Alive Remote",
      null,
      JSON.stringify({ delegatedFrom: { environmentId: "env-win-remote", threadId: "win-live-parent" } })
    );
    ins.run(
      "inbound-dead-remote",
      "Inbound Dead Remote",
      null,
      JSON.stringify({ delegatedFrom: { environmentId: "env-vps-remote", threadId: "vps-deleted-parent" } })
    );
    ins.run(
      "inbound-dead-local-child",
      "Inbound Local Child",
      null,
      JSON.stringify({ lineage: { parentThreadId: "inbound-dead-remote" } })
    );
  });

  const preview = await callTool("delete_orphans", f.args, f.config);
  assert.deepEqual(
    preview.orphans.map((o) => o.threadId),
    ["local-subagent-orphan"]
  );
  assert.equal(preview.outboundRemoteOrphanCandidates.length, 2);
  assert.deepEqual(
    new Set(preview.outboundRemoteOrphanCandidates.map((c) => c.threadId)),
    new Set(["win-child-1", "vps-child-1"])
  );
  assert.equal(preview.inboundRemoteDelegatedCandidates.length, 2);
  assert.ok(preview.deletedOrphanParentIds.includes("deleted-parent-tr"));

  await assert.rejects(
    () =>
      callTool(
        "delete_orphans",
        { ...f.args, verified_remote_orphan_thread_ids: ["unrelated"] },
        f.config
      ),
    /not an inbound remote-delegated session/
  );

  const crossPlan = await callTool(
    "plan_cross_device_cleanup",
    {
      db_path: f.db,
      current_environment_id: "env-mac-local",
      current_thread_id: "coord-mac",
      remote_targets: [
        { environment_id: "env-win-remote", thread_id: "win-child-1", label: "win-1" },
        { environment_id: "env-vps-remote", thread_id: "vps-child-1", label: "vps-1" },
      ],
      scope: "descendants_only",
      action: "delete",
    },
    f.config
  );
  assert.equal(crossPlan.order, "remote_then_local");
  assert.equal(crossPlan.steps.filter((s) => s.phase === 'remote').length, 2);
  assert.equal(crossPlan.steps.filter((s) => s.phase === 'local').length, 0);

  const execRes = await callTool(
    "delete_orphans",
    {
      ...f.args,
      verified_remote_orphan_thread_ids: ["inbound-dead-remote"],
      dry_run: false,
      offline_confirmed: true,
    },
    f.config
  );
  assert.equal(execRes.status, "updated_offline_database");
  assert.deepEqual(
    new Set(execRes.orphans.map((o) => o.threadId)),
    new Set(["local-subagent-orphan", "inbound-dead-local-child", "inbound-dead-remote"])
  );
  assert.ok(!f.deleted().includes("inbound-alive-remote"));
});
