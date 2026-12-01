import assert from "node:assert/strict";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { startHarness } from "./harness.mjs";

test("Obsidian card explicitly enables export and console sync writes to the isolated vault", { timeout: 120000 }, async (t) => {
  const h = await startHarness({ fresh: true });
  t.after(() => h.close());
  const vault = path.join(h.home, "synthetic-vault"), notes = path.join(vault, "Taskuary", "Tasks");
  await mkdir(vault);
  const headers = { "X-Taskuary-Token": h.token, "Content-Type": "application/json" };
  const request = async (route, body) => {
    const response = await fetch(h.fixtureApi + route, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  await request("/api/setup/dismiss", { dismissed: true });
  const card = (await request("/api/connectors")).data.find((item) => item.Type === "obsidian");
  assert.ok(card);
  await request("/api/connectors", { ConnectorId: card.ConnectorId, Active: true, ConfigPatch: { vault } });
  const { taskId } = await request("/api/tasks", { Title: "Synthetic release notes", Kind: "general" });
  assert.ok(taskId);
  assert.equal((await request("/api/obsidian/status")).enabled, false);
  assert.deepEqual(await readdir(vault), []);

  const page = await h.newPage(), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluateOnNewDocument(() => localStorage.setItem("taskuary.language", "en"));
  const press = async (name, keyboard = false) => {
    const button = await page.waitForFunction((label) => [...document.querySelectorAll("button")]
      .find((el) => el.getClientRects().length && !el.disabled && el.textContent.trim() === label), { timeout: 15000 }, name);
    if (keyboard) await button.asElement().press("Enter");
    else await button.asElement().click();
  };
  await page.goto(`${h.ui}/#connector=obsidian`, { waitUntil: "domcontentloaded" });
  await press("Enable task export");
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((el) => el.textContent.trim() === "Disable task export"));
  assert.equal((await request("/api/obsidian/status")).enabled, true);
  await page.evaluate((id) => { location.hash = `#console&mode=local&task=${id}`; }, taskId);
  await page.waitForSelector('[data-tq-task-graph-console]', { visible: true });
  const pending = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/obsidian/sync", { timeout: 8000 });
  const [accepted] = await Promise.all([pending, press("Sync this task")]).catch(async (error) => {
    const text = await page.$eval('[data-tq-task-graph-console]', (el) => el.innerText);
    throw new Error(`sync request: ${error.message}; ${text.slice(-500)}`);
  });
  assert.equal(accepted.status(), 202);
  const ticket = await accepted.json();
  await page.waitForFunction(() => document.querySelector('[data-tq-task-graph-console]')?.innerText.includes('0 failed'), { timeout: 10000 });
  const terminal = await request(`/api/obsidian/status?request_id=${ticket.request_id}`);
  assert.equal(terminal.status, "completed");
  assert.equal(terminal.counts.failed, 0);
  const files = await readdir(notes);
  assert.equal(files.length, 1);
  assert.match(await readFile(path.join(notes, files[0]), "utf8"), /Synthetic release notes/);

  await press("Configure Obsidian");
  const [disabled] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/connectors', { timeout: 8000 }),
    press("Disable task export", true),
  ]);
  assert.equal(disabled.status(), 200);
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((el) => el.textContent.trim() === "Enable task export"));
  assert.equal((await request("/api/obsidian/status")).enabled, false);
  assert.deepEqual(await readdir(notes), files);
  assert.deepEqual(errors, []);
  assert.deepEqual(page.fixtureEscapes, []);
});
