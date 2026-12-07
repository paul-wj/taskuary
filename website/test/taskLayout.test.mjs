// THE TASK PAGE'S LAYOUT: Came from | the one chat (the owner, 2026-11-06: no Close out anywhere), and the work alone - full width - while an agent works
import test from "node:test";
import assert from "node:assert/strict";
import { SECTIONS, homeSection, liveTerminal, soloTodo, cameFrom, cameChip, judgedMarks, agentStatus, agentWord, reportLine, fromStatus, TAB_MOST, focusOf, fromLine, holderName, mainOf, nextInDrawer, sameWords, sectionFade, waitingOn, workPane } from "../src/taskLayout.js";
import { STAGE, sectionOf } from "../src/stages.js";


// The pane receiving focus follows the task's next move after agent work, failures, drafts or replies.
test("focused panes follow the task's next move when work is live, complete or owed", () => {
  // the focus: the Result (or the failed run) once an agent acted, the reply where that is the move; none while live
  assert.equal(focusOf({ result: true, pane: "reply" }), "agent");
  assert.equal(focusOf({ failed: true }), "agent");
  // ...but a draft or emails waiting for Send are the next move: Close out is white, the Result shaded above it (2026-10-27), and the stage is
  // close_out - the work view, so the main view does not change
  assert.equal(focusOf({ result: true, pane: "reply", owed: true }), "reply");
  assert.equal(focusOf({ result: true, pane: "agent", owed: true }), "reply");
  assert.equal(focusOf({ failed: true, owed: true }), "reply");
  assert.equal(focusOf({ live: true, owed: true }), null);
  assert.equal(focusOf({ waiting: true, owed: true }), "none");
  assert.equal(mainOf({ focus: focusOf({ result: true, owed: true }), drafted: true }), "work");
  assert.equal(focusOf({ pane: "reply" }), "reply");
  assert.equal(focusOf({ live: true, result: true }), null);
  // ...and the owner's answers (2026-10-25): a to-do or a goal whitens its own list, else the block with the ask's source - never
  // Send to agent; a task waiting on a person whitens nothing
  assert.equal(focusOf({ pane: "agent", list: true }), "list");
  assert.equal(focusOf({ pane: "agent" }), "source");
  assert.equal(focusOf({ pane: "", waiting: true }), "none");
});


// ONE MAIN VIEW (the owner, 2026-10-26): where the task is up to is the page, the other half its drawer; a phone keeps its stacked page
test("the main view follows where the task is up to: the work with Came from on the left, or the task with the work on the right", () => {
  assert.equal(mainOf({ sessionView: true }), "work", "a live agent");
  assert.equal(mainOf({ focus: "agent" }), "work", "its Result or its failure");
  assert.equal(mainOf({ focus: "reply", drafted: true }), "work", "Close out with a draft");
  // ...nothing drafted yet: the task is the page and the right tab is lit (the owner, 2026-10-26: "highlight the side bar")
  assert.equal(mainOf({ focus: "reply" }), "task", "a reply nothing has drafted");
  assert.equal(nextInDrawer({ main: "task", focus: "reply" }), true);
  assert.equal(nextInDrawer({ main: "task", focus: "source" }), true, "an ask nothing has worked: the agent is next");
  assert.equal(nextInDrawer({ main: "task", focus: "list" }), false, "a to-do's list is itself the move");
  assert.equal(nextInDrawer({ main: "work", focus: "agent" }), false, "Came from is context, never lit");
  // ...and ONLY the task's own next move lights it (the owner, 2026-10-26: "advisor should not light drawer for no reason"): the page's
  // focus, never a word of the Advisor's - the lit tab reads main and focus, and focus is read off the task alone
  assert.equal(nextInDrawer({ main: "task", focus: "list", advice: { verb: "reply" } }), false, "advice lights no tab");
  assert.equal(mainOf({ focus: "list" }), "task", "a to-do or a goal's steps");
  assert.equal(mainOf({ focus: "source" }), "task", "an ask nothing has worked yet");
  assert.equal(mainOf({ focus: "none" }), "task", "a wait on a person");
  assert.equal(mainOf({ focus: "agent", stacked: true }), null, "a phone's stacked page");
  assert.equal(mainOf({ sessionView: true, stacked: true }), "work", "a live agent on a phone too");
});

test("the work column opens the agent or the reply - and what the task is for where the focus named the task", () => {
  assert.equal(workPane({ stage: "agent" }), "agent");
  assert.equal(workPane({ stage: "reply" }), "reply");
  assert.equal(workPane({ stage: "task", kind: "reply", hasSender: true }), "reply", "a reply to somebody opens the reply");
  assert.equal(workPane({ stage: "task", kind: "task", hasSender: true }), "reply");
  assert.equal(workPane({ stage: "task", kind: "coding", hasSender: true }), "agent", "an agent's task opens its plan and start");
  assert.equal(workPane({ stage: "task", kind: "general", hasSender: false }), "agent");
  assert.equal(workPane({ stage: "task", kind: "task", hasSender: false }), "agent", "nobody to answer: the agent half");
  assert.equal(workPane({ stage: "task", kind: "task", codeRun: true }), "reply", "a run of steps has no agent card");
});

// ...and an agent's Result stays open on a task nobody sent, where Stop and save opened an empty Close out under a Result folded to
// two lines (the owner, 2026-10-22: "since it gets crunched down you can not really see the agent report")
test("Stop and save on a task nobody sent keeps its Result the move; a reply, a close or a reply opened by hand make the reply the move", () => {
  assert.equal(workPane({ stage: "reply", kind: "coding", hasSender: false, result: true }), "agent", "nothing in the reply half: the Result");
  assert.equal(workPane({ stage: "reply", kind: "coding", hasSender: true, result: true }), "reply", "a reply is being drafted there");
  assert.equal(workPane({ stage: "reply", kind: "coding", hasSender: false, result: true, replyHas: true }), "reply", "a close, emails, a failed write-up");
  assert.equal(workPane({ stage: "reply", kind: "coding", hasSender: false, result: true, picked: true }), "reply", "the reply opened by hand");
  assert.equal(workPane({ stage: "reply", kind: "coding", hasSender: false, result: false }), "reply", "no Result: nothing to show instead");
});

test("From folds to who and how many", () => {
  assert.equal(fromLine({ sender: { FromName: "Gail Moreno", Channel: "email" }, count: 3 }), "Gail Moreno · 3 messages");
  assert.equal(fromLine({ sender: { FromEmail: "gail@northwind.example" }, count: 1 }), "gail@northwind.example · 1 message");
  assert.equal(fromLine({ sender: { Channel: "whatsapp" }, count: 8 }), "WhatsApp · 8 messages");
  assert.equal(fromLine({ workflow: { title: "Nightly check" } }), "Routine · Nightly check");
  assert.equal(fromLine({ made: "TQ-0007 · made by you 1h ago" }), "TQ-0007 · made by you 1h ago");
});

// FROM LISTS MANY ITEMS, NEWEST ON TOP: a burst of chat lines, a thread with your replies in it - the latest few, then "Show N older"
test("From reads newest on top, the older ones folded behind Show N older", async () => {
  const { fromExpands, fromRows, groupConversations } = await import("../src/taskSources.js");
  const at = (h, m) => `2026-10-21 ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
  const burst = [["Ray Colton", 7, 58], ["Gail Moreno", 8, 2], ["Ray Colton", 8, 10], ["Gail Moreno", 8, 14], ["Ray Colton", 8, 15], ["Gail Moreno", 8, 21]]
    .map(([who, h, m], i) => ({ MessageId: i + 1, Channel: "whatsapp", SourceName: "Site ops", FromName: who, SentAt: at(h, m), BodyText: `line ${i + 1}` }));
  const [g] = groupConversations(burst);
  const rows = fromRows(g, 3);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.m.MessageId), [6, 5, 4], "the newest three, newest first");
  assert.equal(rows[3].older, 3, "then how many older");
  assert.match(rows[3].names, /Ray Colton/);
  assert.equal(rows.length, 4, "the opening message is not pinned under a gap any more");
  assert.deepEqual(fromRows(g, 3, true).map((r) => r.m.MessageId), [6, 5, 4, 3, 2, 1], "Show older draws every one, still newest first");
  assert.equal(fromRows({ msgs: g.msgs.slice(0, 4) }, 3).length, 4, "one more than it keeps is drawn, never folded to 'Show 1 older'");
  assert.equal(fromExpands([g]), true);
  // an email thread with your reply in it reads in its order, your line among theirs
  const thread = groupConversations([
    { MessageId: 10, Channel: "email", ConversationId: "c1", Subject: "AP cutover", FromName: "Gail Moreno", SentAt: at(9, 12), BodyText: "Can you confirm?" },
    { MessageId: "review:3", Channel: "email", ConversationId: "c1", Subject: "AP cutover", FromName: "You", Direction: "out", Status: "context", SentAt: at(9, 40), BodyText: "Yes, Monday." },
    { MessageId: 11, Channel: "email", ConversationId: "c1", Subject: "RE: AP cutover", FromName: "Gail Moreno", SentAt: at(10, 5), BodyText: "Thanks!" }]);
  assert.equal(thread.length, 1, "one thread");
  assert.deepEqual(fromRows(thread[0]).map((r) => r.m.who), ["Gail Moreno", "You", "Gail Moreno"]);
  assert.equal(fromExpands(thread), false, "three letters: nothing folded");
});

// THE TASK-VIEW CLEANUP (owner-approved 2026-10-25): the ask said once, and a task handed to a person opens on who it waits on
test("the ask is the message's own words only when they are the same words, spacing aside", () => {
  assert.ok(sameWords("Are we still on\nfor Thursday?","Are we still on  for Thursday? "));
  assert.ok(!sameWords("Confirm the Thursday cutover", "Are we still on for Thursday?"));
  assert.ok(!sameWords("", ""), "no ask is not the body");
});

// THE BOX ON TOP SAYS WHAT IT IS ABOUT (the owner, 2026-11-29: "it's just a bunch of things to look at and nothing stands out"): a task no
// agent worked - a step waiting on a person, a to-do of his own - led with "TQ-0009 · from email" and a kind, and nothing said what it was
test("the box on top always says what the task is about, and where it stands", async () => {
  const { aboutOf } = await import("../src/taskLayout.js");
  // ...no ask, no message: the title is the lead, never an empty box; the lines that say where it stands under it, blanks dropped
  assert.deepEqual(aboutOf({ title: "Gail: schema sign-off", now: ["Waiting on Gail Moreno. Due Nov 26, 2 days late.", "", null] }),
    { lead: "Gail: schema sign-off", said: false, now: ["Waiting on Gail Moreno. Due Nov 26, 2 days late."] });
  // ...a summary in other words than the title leads
  const ask = "Erin wants the August export checked against the bank feed before Thursday.";
  assert.deepEqual(aboutOf({ title: "Month-end close is short", summary: ask }), { lead: ask, said: true, now: [] });
  // ...but the title's own words are read where they stand: the title leads
  assert.equal(aboutOf({ title: "Month-end close is short", summary: "Month-end close is short" }).lead, "Month-end close is short");
  // ...and NEVER THE MAIL'S WORDS (2026-11-30: a forward's note, its signature and its confidentiality notice led the box): a "summary" that
  // is a stretch of what came in gives way to triage's why, one message or many; with no why, the title
  const note = "Adding @Alex Doyle\nPaula Vance\nChief Financial Officer\nPhone: 555-010-2233\nNOTICE: This confidential message is for its recipient only.";
  const why = "Paula's note only adds Alex to a live SFTP-change thread that Gail handles.";
  assert.equal(aboutOf({ title: "SFTP host change", summary: note, why, words: `${note}\n\nFrom: Ray Colton\n...` }).lead, why);
  assert.equal(aboutOf({ title: "SFTP host change", summary: note, words: note }).lead, "SFTP host change");
  // ...and the watch line under that same why says only when it is back
  assert.deepEqual(aboutOf({ title: "SFTP host change", why, words: note,
    now: [[`Watching: ${why.slice(0, -1)} - back when the thread moves`, "Watching - back when the thread moves"]] }).now, ["Watching - back when the thread moves"]);
  assert.deepEqual(aboutOf({ title: "SFTP host change", words: note, now: [["Watching: x - back", "Watching - back"]] }).now, ["Watching: x - back"]);
});

// THE NOTE, NOT ITS SIGNATURE: What came in's line and an open letter lead with what they wrote; the block under it is one press away
test("a mail's note is read without the signature block and the notice under it", async () => {
  const { noteOf, noteLine } = await import("../src/mailNote.js");
  const mail = "Adding @Alex Doyle (mailto:alex@northwind.example)\n\nPaula Vance\nChief Financial Officer\nPhone:\nEmail: paula@northwind.example\n555-010-2233\n\nNOTICE: This confidential message is for its recipient only.";
  assert.equal(noteLine(mail), "Adding @Alex Doyle");
  assert.match(noteOf(mail).tail, /^Paula Vance\nChief Financial Officer[\s\S]*NOTICE/);
  assert.deepEqual(noteOf("Thanks, I will look today.\n-- \nGail Moreno"), { note: "Thanks, I will look today.", tail: "-- \nGail Moreno" });
  // ...a number or an address that is part of a sentence stays in it, and so does a link
  for (const t of ["Send it to:\nerin@vendor.example\nby Friday please.", "The plan is here:\nhttps://docs.example/plan\nPlease review it.", "Call me\n555-010-2233"])
    assert.deepEqual(noteOf(t), { note: t, tail: "" });
});

// THE WHOLE EMAIL (the owner, 2026-12-02): a reply on a two-mail Outlook chain opened from its row as one long text, the quoted From:/Sent:/
// To:/Subject: blocks plain among the words. Drawn by the real component every surface opens it with: the note, then each earlier mail its own
// row under its sender - never the quoted header lines as text
test("the whole email of a reply on an Outlook chain reads as the note over its earlier mails, each its own", async () => {
  const { build } = await import("esbuild"), resolveDir = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const out = await build({ stdin: { resolveDir, loader: "jsx", contents: `
    import React from "react"; import { renderToStaticMarkup } from "react-dom/server.browser"; import { WholeMail, wholeOf } from "./src/MailText.jsx";
    export { wholeOf }; export const html = (doc, note) => renderToStaticMarkup(<WholeMail doc={doc} note={note} />);` },
    bundle: true, write: false, format: "esm", jsx: "automatic", platform: "node", logLevel: "silent", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "axios", setup(b) { b.onResolve({ filter: /^axios$/ }, () => ({ path: "axios", namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ loader: "js", contents: "const a = { get: async () => ({ data: {} }), interceptors: { request: { use() {} }, response: { use() {} } }, defaults: { headers: { common: {} } } }; export default { ...a, create: () => a };" })); } }],
    loader: { ".css": "empty", ".png": "empty", ".svg": "empty", ".jpg": "empty", ".woff2": "empty", ".json": "json" } });
  const { writeFileSync } = await import("node:fs"), { join } = await import("node:path"), { pathToFileURL } = await import("node:url");
  const f = join((await import("../browser/tempdirs.mjs")).ownTemp("tq-whole-"), "whole.mjs"); writeFileSync(f, out.outputFiles[0].text);
  const { html, wholeOf } = await import(pathToFileURL(f).href);
  // /api/messages/<id> for the reply, its Chain as the server splits it (tests/test_api.py pins that split)
  const doc = { MessageId: 7, Channel: "email", Links: [], ReadText: "Thursday works for me. I will send the agenda tonight.\n\nErin Blake\nOperations Lead\n555-010-4400",
    Chain: [{ from: "Gail Moreno", email: "gail@northwind.example", sent: "Thursday, November 19, 2026 3:30 PM", to: "Erin Blake <erin@northwind.example>",
              subject: "RE: Q4 planning review", text: "Could we move the review to Thursday afternoon instead?" },
            { from: "Erin Blake", email: "erin@northwind.example", sent: "Wednesday, November 18, 2026 9:12 AM", to: "Gail Moreno <gail@northwind.example>",
              subject: "Q4 planning review", text: "Here is the draft schedule for the quarter. Comments welcome." }] };
  const got = html(doc, doc.ReadText);
  const rows = got.split("data-tq-chain-mail").slice(1);
  assert.equal(rows.length, 2, got);
  assert.match(rows[0], /Gail Moreno[\s\S]*November 19, 2026 3:30 PM[\s\S]*Could we move the review/);
  assert.match(rows[1], /Erin Blake[\s\S]*November 18, 2026 9:12 AM[\s\S]*Here is the draft schedule/);
  assert.match(got, /^[\s\S]*Thursday works for me[\s\S]*data-tq-chain-mail/, "the note leads, the earlier mails under it");
  assert.doesNotMatch(got, /(From|Sent|Subject):/, "no quoted header line drawn as text");
  // ...and a mail with nothing split off has no chain: its words as they came stand
  assert.equal(wholeOf({ Chain: [] }), null);
});

test("a task waiting on a person says who and when it was due", () => {
  const now = new Date(2026, 9, 25, 9, 0);
  const task = { Status: "waiting", Assignee: "person:erin.blake@northwind.example", DueAt: "2026-10-23" };
  assert.equal(holderName("erin.blake@northwind.example"), "Erin Blake");
  assert.match(waitingOn({ task, now }).line, /^Waiting on Erin Blake\. Due Oct 23, 2 days late\.$/);
  // ...the name their own mail signs with, where the task has it
  assert.equal(waitingOn({ task, now, messages: [{ FromEmail: "Erin.Blake@northwind.example", FromName: "Erin B." }] }).name, "Erin B.");
  assert.equal(waitingOn({ task: { ...task, DueAt: "" }, now }).line, "Waiting on Erin Blake.");
  assert.equal(waitingOn({ task: { ...task, DueAt: "2026-10-30" }, now }).line, "Waiting on Erin Blake. Due Oct 30.");
  assert.equal(waitingOn({ task: { ...task, Status: "open" }, now }), null, "not waiting");
  assert.equal(waitingOn({ task: { ...task, Assignee: "agent:coding" }, now }), null, "an agent is not a person it waits on");
});

// the state matrix (2026-10-28): the Agent tab read "AGENT REPORT" - the report's marker, not what it said
test("a report's line is its Summary, never its AGENT REPORT marker", () => {
  assert.equal(reportLine("AGENT REPORT\nDetermination: Ray has it.\nActions: Read the sheet.\nSummary: Ray has the code."), "Ray has the code.");
  assert.equal(reportLine("AGENT REPORT\nDetermination: Ray has it."), "Ray has it.");
  assert.equal(reportLine("Looked at the sheet."), "Looked at the sheet.");
  assert.equal(reportLine(""), "");
  // a first line ending on a colon carries the line it opens - never "It says:" and nothing (the email walk, 2026-10-29)
  assert.equal(reportLine("AGENT REPORT\nThe vendor page says:\nRegistration closes Friday."), "The vendor page says: Registration closes Friday.");
  assert.equal(reportLine("Summary: It says:"), "Summary: It says:".replace(/^Summary:\s*/, ""));
});

// ANSWERED OUTSIDE TASKUARY (the owner, 2026-10-29): Mark done is filled for it, on the task's one row - the move names no section of the
// page (2026-11-06), so where the task opens is its kind's and stage's alone
// ...and the Agent's tab says its own state, no Advisor's next move (the owner, 2026-11-09: "assistant/advisor should only be on rail")
test("the Agent tab says its own state without repeating the Advisor's next move", () => {
  assert.equal(agentStatus({ word: "finished", advisor: "Mark done" }).foot, "✓ Done", "an Advisor's word handed in is said nowhere");
  assert.equal(agentStatus({ word: "not started" }).foot, "");
});


// EVERY TASK IS CAME FROM AND ITS ONE CHAT (the owner, 2026-11-06, on a to-do still showing Close out: "i thought we removed this from everywhere?
// ... there should no longer be close out code anywhere"): general, reply, coding - its live terminal a toggle inside the chat - and a plain
// to-do, which opens on what came in; one no agent has touched is that section alone, the box at its foot
test("no task kind or state lays a Close out section: Came from and the chat, a to-do nobody started Came from alone", () => {
  assert.deepEqual(SECTIONS.map((s) => s.key), ["from", "agent"]);
  for (const kind of ["general", "reply", "coding", "task", "research", "", undefined])
    for (const stage of Object.keys(STAGE)) {
      const at = homeSection(kind, stage);
      assert.ok(SECTIONS.some((s) => s.key === at), `${kind} · ${stage} -> ${at}`);
      assert.equal(at, kind === "task" ? sectionOf(stage) : "agent", `${kind} · ${stage}: every kind but a to-do opens on its chat`);
    }
  assert.ok(Object.values(STAGE).every((s) => s.section !== "close" && s.key !== "close_out"), "no stage names Close out");
  assert.equal(homeSection("task", "todo"), "from", "a to-do opens on what came in");
  assert.equal(homeSection("task", "agent_result"), "agent", "...and on its chat once an agent has a Result on it");
  // ...a to-do nobody started is one section; once anything ran, or for any other kind, two
  assert.equal(soloTodo({ kind: "task" }), true);
  assert.equal(soloTodo({ kind: "task", started: true }), false);
  for (const kind of ["general", "reply", "coding", ""]) assert.equal(soloTodo({ kind }), false, kind);
  // ...a live CODING terminal is the toggle in its chat; a general agent's own live chat ("assistant" mode) is not one
  assert.equal(liveTerminal({ alive: true, mode: "pty" }), true);
  assert.equal(liveTerminal({ alive: true }), true);
  assert.equal(liveTerminal({ alive: true, mode: "assistant" }), false);
  assert.equal(liveTerminal({ alive: false, mode: "pty" }), false);
  assert.equal(liveTerminal(null), false);
});

// ONE RULE FOR EVERY KIND (the owner, 2026-11-08): any agent, turn or draft on a task opens it on its chat with Came from the thin arrow tab -
// a reply kept a spine that cut its message to three lines; only a task with nothing but what came in opens on Came from
test("every kind with a chat opens on it, Came from folded thin; one with none opens on Came from", () => {
  for (const kind of ["reply", "general", "coding", "task"]) {
    assert.equal(homeSection(kind, "to_reply", true), "agent", kind);
    assert.equal(homeSection(kind, "to_reply", false), "from", kind);
  }
});

// THE RAIL WALK (2026-11-12): every Next and row click drew the next task's header over an empty body for ~0.4s - the section's fade-in, meant
// for a switch, ran on its first draw too. The section an item is first drawn on draws at once; a switch after it fades; another item starts again.
test("a task's first section draws at once; only a switch fades its words in", () => {
  let m = sectionFade(null, null, 7);                 // ...the page's first frame, before its width is known: no section yet
  m = sectionFade(m, "agent", 7); assert.equal(m.moved, false, "the section the task is first drawn on draws at once");
  m = sectionFade(m, "agent", 7); assert.equal(m.moved, false);
  m = sectionFade(m, "from", 7); assert.equal(m.moved, true, "a switch fades in");
  m = sectionFade(m, "agent", 7); assert.equal(m.moved, true, "...and so does the switch back");
  m = sectionFade(m, "from", 8); assert.equal(m.moved, false, "the next task (Next, a rail click) draws at once whatever it opens on");
  // ...an item that names where it opens: its stale section from the item before is no switch
  let r = sectionFade(null, "report", "k1", "report"); r = sectionFade(r, "agent", "k2", "report"); assert.equal(r.moved, false);
  r = sectionFade(r, "report", "k2", "report"); assert.equal(r.moved, false); r = sectionFade(r, "agent", "k2", "report"); assert.equal(r.moved, true);
  // ...and the page's OWN move is no switch (the bug hunt, 2026-11-12): a job New had just made was first laid on Came from, its chat not read
  // yet; the chat landed and the page homed on it - and faded its words in over 0.4s of empty body. Only the owner's switch fades
  let h = sectionFade(null, "from", 9, "from"); h = sectionFade(h, "agent", 9, "agent"); assert.equal(h.moved, false, "the page went home: no fade");
  h = sectionFade(h, "from", 9, "agent"); assert.equal(h.moved, true, "the owner's switch away from it fades");
});

test("a chat that lands after the task's first read opens the chat, and stays the chat once it is there", async () => {
  // New → "email Erin for the vendor list" → Draft it: the task was read before its draft was written, the page homed on Came from from that
  // read, and the draft and its Send sat in the folded chat under a "ready to send" header - nothing on screen to press
  const { chatLatch } = await import("../src/taskLayout.js");
  let m = chatLatch(null, 1, false); assert.equal(m.on, false);
  m = chatLatch(m, 1, true); assert.equal(m.on, true, "the draft landing opens the chat");
  m = chatLatch(m, 1, false); assert.equal(m.on, true, "...and its Send never folds it back to Came from");
  m = chatLatch(m, 2, false); assert.equal(m.on, false, "another task reads its own");
});


// A "LAST, FIRST" SENDER IS CALLED BY THEIR NAME (the owner's live task, 2026-11-25: Outlook's "Moreno, Gail at Partner Co" read as written,
// and its Trust "Trust Moreno,") - who it came from, the spine's line and the chat's run all read personName
test("an Outlook 'Last, First at Org' sender reads First Last wherever the page names them", async () => {
  const { senderOf } = await import("../src/taskSources.js");
  const m = { Channel: "email", SourceName: "alex@northwind.example", FromName: "Moreno, Gail at Partner Co", FromEmail: "gail@partner.example" };
  assert.equal(cameFrom(m), "Gail Moreno");
  assert.equal(fromLine({ sender: m, count: 2 }), "Gail Moreno · 2 messages");
  assert.equal(senderOf(m), "Gail Moreno");
  assert.equal(waitingOn({ task: { Status: "waiting", Assignee: "person:gail@partner.example" }, messages: [m] })?.name, "Gail Moreno");
});

// THE MESSAGE'S MARKS - how hard, how sensitive - are said in one place, beside who sent it (the owner, 2026-11-25: under the attachments pill)
test("triage's marks on a message: only where not ordinary", () => {
  assert.equal(judgedMarks({ difficulty: "hard", data_class: "sensitive" }), "hard work · sensitive data");
  assert.equal(judgedMarks({ data_class: "sensitive" }), "sensitive data");
  assert.equal(judgedMarks({ difficulty: "standard", data_class: "ordinary" }), "");
  assert.equal(judgedMarks(null), "");
});
