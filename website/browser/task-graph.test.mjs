import assert from "node:assert/strict";
import test from "node:test";
import { startHarness } from "./harness.mjs";

const taskNode = (id, label, status = "open") => ({ id: `task:${id}`, type: "task", task_id: id, label, status, created_at: "2025-03-01T10:00:00" });
const globalGraph = (status = "open") => ({
  mode: "full", task_count: 2, omitted_relations: false, groups: [],
  nodes: [
    taskNode(25, "Review invoice handoff", status),
    taskNode(26, "Confirm close-out", "done"),
    { id: "project:7", type: "project", project_id: 7, label: "Operations" },
    { id: "person:opaque-1", type: "person", label: "Morgan Lee" },
    { id: "skill:invoice-check", type: "skill", slug: "invoice-check", label: "Invoice check", published_at: "2026-01-02T00:00:00" },
  ],
  edges: [
    ["project", "task:25", "project:7"],
    ["person", "task:25", "person:opaque-1"],
    ["skill", "skill:invoice-check", "task:25"],
    ["parent", "task:25", "task:26"],
  ],
});
const localGraph = (id = 25) => {
  const neighbor = id === 25 ? 26 : 25;
  return {
    mode: "local", focus: `task:${id}`, truncated: false,
    nodes: [taskNode(id, id === 25 ? "Review invoice handoff" : "Confirm close-out"), taskNode(neighbor, neighbor === 25 ? "Review invoice handoff" : "Confirm close-out", neighbor === 26 ? "done" : "open"), { id: "skill:invoice-check", type: "skill", slug: "invoice-check", label: "Invoice check" }],
    edges: [["parent", `task:${id}`, `task:${neighbor}`], ["skill", "skill:invoice-check", `task:${id}`]],
  };
};
const overviewGraph = () => ({
  mode: "overview", task_count: 350, omitted_relations: true, groups: [
    { id: "group:7", type: "group", project_id: 7, label: "Operations", count: 120 },
    { id: "group:8", type: "group", project_id: 8, label: "Finance", count: 100 },
    { id: "group:other", type: "group", label: null, count: 130 },
    { id: "group:0", type: "group", project_id: null, label: null, count: 10 },
  ],
  nodes: [
    { id: "group:7", type: "group", project_id: 7, label: "Operations", count: 120 },
    { id: "group:8", type: "group", project_id: 8, label: "Finance", count: 100 },
    { id: "group:other", type: "group", label: null, count: 130 },
    { id: "group:0", type: "group", project_id: null, label: null, count: 10 },
    { id: "person:opaque-1", type: "person", label: "Morgan Lee" },
    { id: "skill:invoice-check", type: "skill", slug: "invoice-check", label: "Invoice check" },
  ],
  edges: [["person", "group:7", "person:opaque-1", 4], ["skill", "skill:invoice-check", "group:8", 3]],
});

const interceptGraph = async (page, ui, { overviewMode = false } = {}) => {
  const requests = [];
  page.off("request", page.fixtureRequestGuard);
  page.on("request", async (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/task-graph") {
      const query = Object.fromEntries(url.searchParams.entries());
      requests.push(query);
      if (query.mode === "local") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(localGraph(Number(query.task_id || 25))) });
      if (query.group === "0") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ...globalGraph(), tasks: [taskNode(25, "Review invoice handoff"), taskNode(26, "Confirm close-out")] }) });
      if (query.group === "other") {
        const pageNumber = Number(query.page || 1);
        const groups = pageNumber === 1
          ? Array.from({ length: 50 }, (_, index) => ({ id: `group:${index + 20}`, type: "group", project_id: index + 20, label: `Legacy ${index + 20}`, count: 2 }))
          : Array.from({ length: 5 }, (_, index) => ({ id: `group:${index + 70}`, type: "group", project_id: index + 70, label: `Legacy ${index + 70}`, count: 1 }));
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "overview", task_count: 130, group_count: 55, groups, nodes: [], edges: [], scope: { group: "other", page: pageNumber } }) });
      }
      if (query.group === "20") {
        const pageNumber = Number(query.page || 1);
        const tasks = Array.from({ length: pageNumber === 1 ? 50 : 23 }, (_, index) => {
          const taskId = 200 + (pageNumber - 1) * 50 + index;
          return { id: `task:${taskId}`, type: "task", task_id: taskId, label: `Legacy task ${taskId}`, status: "done" };
        });
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "overview", task_count: 73, omitted_relations: true, nodes: [], edges: [], tasks, scope: { group: 20, page: pageNumber } }) });
      }
      if (query.since === "2020-01-01") {
        await new Promise((resolve) => setTimeout(resolve, 900));
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ...globalGraph(), task_count: 1 }) });
      }
      if (query.until === "2026-12-31") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ...globalGraph(), task_count: 3 }) });
      if (query.status === "done") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "full", task_count: 0, nodes: [], edges: [], groups: [], omitted_relations: false }) });
      if (query.mode === "global") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(overviewMode ? overviewGraph() : globalGraph(query.status || "open")) });
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(globalGraph()) });
    }
    if (url.pathname === "/api/tasks") {
      requests.push({ search: url.searchParams.get("q") || "" });
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ data: [{ TaskId: 26, Title: "Confirm close-out", ref: "TQ-0026" }] }) });
    }
    if (["data:", "blob:", "about:"].includes(url.protocol) || url.origin === ui) return request.continue();
    if (["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)) page.fixtureBlockedAssets.push(url.href);
    else page.fixtureEscapes.push(url.href);
    return request.abort("blockedbyclient");
  });
  return requests;
};

const waitForHash = (page, expression) => page.waitForFunction((pattern) => new RegExp(pattern).test(window.location.hash), { timeout: 15000 }, expression);
const clickButton = async (page, text) => {
  const handle = await page.waitForFunction((label) => [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === label), { timeout: 15000 }, text);
  await handle.asElement().click();
};
const clickOption = async (page, text) => {
  const handle = await page.waitForFunction((label) => [...document.querySelectorAll('[role="option"]')].find((option) => option.textContent.trim() === label), { timeout: 15000 }, text);
  await handle.asElement().click();
};

test("control center graph navigates global and local, opens a published skill, and localizes in both languages", { timeout: 240000 }, async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const page = await h.newPage(), errors = [], consoleErrors = [];
  const requests = await interceptGraph(page, h.ui);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  await page.goto(`${h.ui}/`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.setItem("taskuary.language", "en"));
  await page.reload({ waitUntil: "domcontentloaded" });
  const nav = await page.waitForSelector('button[aria-label="Control center"]', { visible: true, timeout: 30000 });
  await nav.click();
  try { await page.waitForFunction(() => location.hash.startsWith("#console"), { timeout: 10000 }); }
  catch (error) {
    throw new Error(`${error.message}; hash=${new URL(page.url()).hash}; pageerrors=${errors.join(" | ")}; console=${consoleErrors.join(" | ")}; nav=${await page.$eval('button[aria-label="Control center"]', (button) => `${button.textContent}|${button.getAttribute("aria-pressed")}|${button.outerHTML.slice(0, 250)}`)}`);
  }
  try { await page.waitForSelector('[data-tq-task-graph-console] svg[aria-label="Task relationship graph"]', { visible: true, timeout: 30000 }); }
  catch (error) {
    const graph = await page.$eval('[data-tq-task-graph-console]', (element) => element.textContent).catch(() => "no graph container");
    throw new Error(`${error.message}; hash=${new URL(page.url()).hash}; pageerrors=${errors.join(" | ")}; console=${consoleErrors.join(" | ")}; graph=${graph}; graphRequests=${JSON.stringify(requests)}`);
  }
  assert.equal(new URL(`${h.ui}${page.url().split(h.ui)[1]}`).hash.startsWith("#console"), true);
  await page.click('[aria-label="Task status filter"]');
  await clickOption(page, "Graph status: done");
  await page.waitForFunction(() => document.querySelector('[data-tq-graph-counts]')?.textContent.includes("0 matching tasks"));
  assert.equal(requests.some((query) => query.status === "done"), true);
  const reset = await page.waitForFunction(() => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Reset to all tasks'));
  await reset.asElement().press('Enter');
  try { await page.waitForFunction(() => document.querySelector('[data-tq-graph-counts]')?.textContent.includes("2 matching tasks"), { timeout: 8000 }); }
  catch (error) { throw new Error(`${error.message}; hash=${new URL(page.url()).hash}; requests=${JSON.stringify(requests)}; errors=${errors.join(" | ")}`); }
  await (await page.$('[aria-label="Confirmed project filter"]')).press('Enter');
  const [projectRequest] = await Promise.all([
    page.waitForRequest((request) => new URL(request.url()).searchParams.get("project") === "7", { timeout: 8000 }),
    clickOption(page, "Operations"),
  ]);
  assert.equal(new URL(projectRequest.url()).pathname, "/api/task-graph");
  await waitForHash(page, "project=7");
  await page.waitForSelector('.MuiMenu-root[role="presentation"]', { hidden: true });
  await clickButton(page, "Clear filters");
  await page.waitForFunction(() => document.querySelector('[data-tq-graph-counts]')?.textContent.includes("2 matching tasks"));

  const search = await page.waitForSelector('input[aria-label="Find a task by number or title"]', { visible: true });
  await search.click();
  const [response] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).searchParams.get('q') === 'close-out', { timeout: 8000 }),
    search.type("close-out"),
  ]);
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).data[0].TaskId, 26);
  const taskOption = '[data-tq-task-graph-console] [role="listbox"] [role="option"]';
  try { await page.waitForSelector(taskOption, { visible: true, timeout: 8000 }); }
  catch (error) {
    const value = await search.evaluate((el) => el.value).catch(() => null);
    const result = await page.$eval('[data-tq-task-graph-console] [role="listbox"]', (el) => el.textContent).catch(() => null);
    throw new Error(`${error.message}; input=${value}; list=${result}; requests=${JSON.stringify(requests)}; errors=${errors.join(" | ")}`);
  }
  assert.equal(requests.some((query) => query.search === "close-out"), true);
  await page.click(taskOption);
  await waitForHash(page, "mode=local");
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Local graph for task TQ-0026"));

  await clickButton(page, "Back to global");
  await waitForHash(page, "mode=global");
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console] svg[aria-label="Task relationship graph"]'));
  await page.waitForFunction(() => document.querySelector('g[role="button"][aria-label^="TQ-0026"]')?.getAttribute("aria-pressed") === "true");
  await page.click('g[role="button"][aria-label^="TQ-0025"]');
  await clickButton(page, "Open task");
  await waitForHash(page, "task=25");
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tq-task-graph-console]', { visible: true, timeout: 30000 });
  await page.click('g[role="button"][aria-label="Invoice check"]');
  await clickButton(page, "Open published skill");
  await page.waitForFunction(() => location.hash.includes("skills=library") && location.hash.includes("skill%3A") || location.hash.includes("skills=library") && location.hash.includes("skill:"), { timeout: 15000 });
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tq-task-graph-console]', { visible: true, timeout: 30000 });

  await page.evaluate(() => { localStorage.setItem("taskuary.language", "zh-CN"); });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tq-task-graph-console]', { visible: true, timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("控制中心"));
  const toolReport = await page.waitForFunction(() => [...document.querySelectorAll('nav[aria-label="Taskuary 工具"] button')].find((button) => /报告|报表|Reports/.test(button.textContent)));
  await toolReport.asElement().press('Enter');
  await waitForHash(page, 'report=reports');
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tq-task-graph-console]', { visible: true });
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Obsidian 任务导出"));
  assert.deepEqual(errors, []);
  assert.deepEqual(page.fixtureEscapes, []);
});

test("overview mode drills through other groups and paged oversized groups without stale responses winning", { timeout: 240000 }, async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const page = await h.newPage(), errors = [], consoleErrors = [];
  const requests = await interceptGraph(page, h.ui, { overviewMode: true });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  await page.goto(`${h.ui}/#console`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.setItem("taskuary.language", "en"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tq-task-graph-console] svg[aria-label="Task relationship graph"]', { visible: true, timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Global overview (grouped)"));
  await page.click('g[role="button"][aria-label="Uncategorized"]');
  await waitForHash(page, "group=0");
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Tasks in this group"));
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('g[role="button"][aria-label="Other groups"]', { visible: true });
  await page.click('g[role="button"][aria-label="Other groups"]');
  await page.waitForFunction(() => location.hash.includes("group=other"));
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Legacy 20"));
  assert.match(page.url(), /group=other/);
  await clickButton(page, "Legacy 20 · 2");
  await page.waitForFunction(() => location.hash.includes("group=20"));
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Legacy task 200"));
  assert.equal(requests.some((query) => query.group === "20" && (!query.page || query.page === "1")), true);
  await clickButton(page, "Next");
  await page.waitForFunction(() => location.hash.includes("group=20") && location.hash.includes("page=2"));
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Legacy task 250"));
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => location.hash.includes("group=other"));
  await clickButton(page, "Next");
  await page.waitForFunction(() => location.hash.includes("group=other") && location.hash.includes("page=2"));
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.textContent.includes("Legacy 70"));
  await page.evaluate(() => { location.hash = "#console&since=2020-01-01"; });
  for (let attempt = 0; attempt < 80 && !requests.some((query) => query.since === "2020-01-01"); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(requests.some((query) => query.since === "2020-01-01"), true);
  await page.evaluate(() => { location.hash = "#console&until=2026-12-31"; });
  await page.waitForFunction(() => document.querySelector('[data-tq-graph-counts]')?.textContent.includes("3 matching tasks"));
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.match(await page.$eval('[data-tq-graph-counts]', (element) => element.textContent), /3 matching tasks/);
  assert.deepEqual(errors, []);
  assert.deepEqual(page.fixtureEscapes, []);
});


test("large graph becomes interactive with every task counted", { timeout: 120000 }, async (t) => {
  const h = await startHarness({ fresh: true, largeGraph: true });
  t.after(() => h.close());
  const page = await h.newPage(), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluateOnNewDocument(() => localStorage.setItem("taskuary.language", "en"));
  await page.goto(`${h.ui}/#report=reports`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tq-browse="reports"]', { visible: true, timeout: 30000 });
  const started = Date.now();
  await page.evaluate(() => { location.hash = "#console"; });
  await page.waitForSelector('g[role="button"][aria-label="Uncategorized"]', { visible: true, timeout: 10000 });
  const elapsed = Date.now() - started;
  assert.match(await page.$eval('[data-tq-graph-counts]', (el) => el.textContent), /1000 matching tasks/);
  t.diagnostic(`1,000 tasks / 2,000 relations: ${elapsed} ms from console navigation to interactive group`);
  assert.ok(elapsed <= 2000, `first interactive graph took ${elapsed} ms`);
  assert.deepEqual(errors, []);
  assert.deepEqual(page.fixtureEscapes, []);
});
