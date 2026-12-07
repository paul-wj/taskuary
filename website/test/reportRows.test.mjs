import test from "node:test";
import assert from "node:assert/strict";
import { jsonRows } from "../src/reportRows.js";

test("a data report's JSON lines read as rows; anything else stays text", () => {
  assert.deepEqual(jsonRows('{"site": "Lakeview", "headcount": 112}\n{"site": "Riverside", "headcount": 98}\n'),
    [{ site: "Lakeview", headcount: 112 }, { site: "Riverside", headcount: 98 }]);
  assert.equal(jsonRows("Three things came in.\n{\"a\": 1}"), null);
  assert.equal(jsonRows('{"nested": {"a": 1}}'), null);
  assert.equal(jsonRows(""), null);
});

// a new report started on SQL Server whether or not there was one, and its warning was a sentence with no way to act
// (the UX walk, 2026-10-22): it starts on the first connected source, and the warning is a button to that card
test("a new report starts on the first connected source", async () => {
  const { firstConnected } = await import("../src/sourceShape.js");
  const ok = { LastSyncAt: "2026-10-22 09:00", LastError: null };
  assert.equal(firstConnected(["mssql", "s3_object", "rss"], [{ Type: "aws", ...ok }], { s3_object: "aws" }), "s3_object");
  assert.equal(firstConnected(["mssql", "rss"], [{ Type: "mssql", LastSyncAt: "x", LastError: "login failed" }]), null);
  assert.equal(firstConnected(["mssql"], [{ Type: "mssql" }]), null);   // never read: not connected
});

// A DATA REPORT READS AS ONE (the owner, 2026-10-28: "the report on the demo site looks horrible"): its measure and its name picked as the
// server picks its chart, a run of days drawn as a line and a ranking as bars, every number of a column at one count of decimals, and one
// line of what it found - the total where a total means something, and the row that stands out
test("a report's rows say their chart, their columns' decimals and one line of what they found", async () => {
  const { reportShape, reportSummary, places, fmtNum } = await import("../src/reportRows.js");
  const ap = [{ vendor: "Alvarez Supply", past_due: 18420.55 }, { vendor: "Northline Linen", past_due: 9310 }, { vendor: "Kesler Medical", past_due: 7715.4 }];
  const s = reportShape(ap);
  assert.deepEqual([s.lab, s.val, s.chart, s.dated], ["vendor", "past_due", "bars", false]);
  assert.equal(places(ap, "past_due"), 2);
  assert.deepEqual(ap.map((r) => fmtNum(r.past_due, 2)), ["18,420.55", "9,310.00", "7,715.40"]);
  // ...money in cents, a measure's one decimal never padded (walk 38: "Amount ($)" read 1,200.0 and 480.5)
  const owed = [{ "Amount ($)": 1200, hours: 8 }, { "Amount ($)": 480.5, hours: 7.5 }];
  assert.deepEqual(owed.map((r) => fmtNum(r["Amount ($)"], places(owed, "Amount ($)"))), ["1,200.00", "480.50"]);
  assert.deepEqual(owed.map((r) => fmtNum(r.hours, places(owed, "hours"))), ["8", "7.5"]);
  assert.equal(reportSummary(ap), "3 rows · 35,445.95 past due in all · largest Alvarez Supply at 18,420.55 (52%)");
  const days = [38, 41, 35, 52, 71].map((t, i) => ({ day: `2026-08-${18 + i}`, tickets: t }));
  assert.equal(reportShape(days).chart, "line");
  const latestPeak = reportSummary(days);
  for (const value of ["5", "237", "71", "22"]) assert.ok(latestPeak.includes(value));
  const earlierPeak = reportSummary([...days, { day: "2026-08-23", tickets: 9 }]);
  for (const value of ["6", "246", "71", "9"]) assert.ok(earlierPeak.includes(value));
  // an average is not summed; a table with no number has no chart; numbers sent as strings still count
  const average = reportSummary([{ site: "Lakeview", avg_wait: 4 }, { site: "Riverside", avg_wait: 7 }]);
  assert.ok(average.includes("Riverside"));
  assert.ok(average.includes("7"));
  assert.ok(!average.includes("11"), "averages are not summed");
  assert.equal(reportShape([{ site: "Lakeview", lead: "Erin Blake" }, { site: "Riverside", lead: "Gail Moreno" }]).chart, null);
  assert.equal(reportShape([{ site: "Lakeview", headcount: "1,112" }, { site: "Riverside", headcount: "98" }]).val, "headcount");
  // ...and a row's id is no measure (the visual audit, 2026-11-13: a report of open tasks charted "task_id by ref", TQ-0002 at 2, TQ-0001 at 1)
  const tasks = [{ task_id: 2, ref: "TQ-0002", title: "Reminder" }, { task_id: 1, ref: "TQ-0001", title: "Compare" }];
  assert.deepEqual([reportShape(tasks).val, reportShape(tasks).chart], [null, null]);
  assert.equal(reportShape([{ task_id: 2, ref: "TQ-0002", days_open: 9 }, { task_id: 1, ref: "TQ-0001", days_open: 3 }]).val, "days_open");
});

// walk 20: the End-of-day brief read "daily at 18:00 · never ran" beside its own "last run · 1m ago" - Run now leaves no poll stamp
test("a report's row says it ran when its last run did, whatever road ran it", async () => {
  const { lastRanAt } = await import("../src/reportRows.js");
  assert.equal(lastRanAt({ SourceId: 7, LastPolledAt: null }, { 7: { at: "2026-11-25 03:12:00" } }), "2026-11-25 03:12:00");
  assert.equal(lastRanAt({ SourceId: 7, LastPolledAt: "2026-11-24 18:00:00" }, {}), "2026-11-24 18:00:00");
  assert.equal(lastRanAt({ SourceId: 7 }, {}), null);
});
