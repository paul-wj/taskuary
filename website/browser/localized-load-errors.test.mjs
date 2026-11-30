import assert from "node:assert/strict";
import test from "node:test";
import { startHarness } from "./harness.mjs";

test("task and document load failures show localized alerts without replacing the view", { timeout: 120000 }, async (t) => {
  const h = await startHarness({ fresh: true });
  t.after(() => h.close());
  const headers = { "X-Taskuary-Token": h.token, "Content-Type": "application/json" };
  const create = await fetch(`${h.fixtureApi}/api/tasks`, { method: "POST", headers,
    body: JSON.stringify({ Title: "Repair nightly export", Kind: "coding", Tags: "held:repo" }) });
  assert.ok(create.ok);
  const { taskId } = await create.json();
  const dismiss = await fetch(`${h.fixtureApi}/api/setup/dismiss`, { method: "POST", headers, body: JSON.stringify({ dismissed: true }) });
  assert.ok(dismiss.ok);

  const page = await h.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.evaluateOnNewDocument(() => localStorage.setItem("taskuary.language", "zh-CN"));
  let refused = `/api/tasks/${taskId}`;
  page.off("request", page.fixtureRequestGuard);
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.origin === h.ui && r.method() === "GET" && url.pathname === refused) {
      return r.respond({ status: 503, contentType: "application/json", body: "{}" });
    }
    return page.fixtureRequestGuard(r);
  });
  const alert = (text) => page.waitForFunction((word) => [...document.querySelectorAll('[role="alert"]')]
    .some((el) => el.innerText.includes(word)), { timeout: 12000 }, text);

  await page.goto(`${h.ui}/#task=${taskId}`, { waitUntil: "domcontentloaded" });
  await alert("无法加载任务");
  assert.ok(await page.$(`[data-tq-task-page="${taskId}"]`));
  refused = "";
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tq-section-tab="from"]', { visible: true, timeout: 12000 });
  assert.ok(!(await page.$eval("body", (el) => el.innerText.includes("无法加载任务"))));

  refused = "/api/doc/soul";
  await page.goto(`${h.ui}/#settings=docs&doc=soul`, { waitUntil: "domcontentloaded" });
  await alert("无法加载文档");
  await page.waitForSelector('textarea:not([aria-hidden="true"])', { visible: true, timeout: 12000 });
  assert.deepEqual(errors, []);
  assert.deepEqual(page.fixtureEscapes, []);
});
