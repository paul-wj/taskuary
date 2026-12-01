import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, Checkbox, CircularProgress, FormControlLabel, MenuItem, Select, TextField, Typography } from "@mui/material";
import AccountTreeIcon from "@mui/icons-material/AccountTree";
import RefreshIcon from "@mui/icons-material/Refresh";
import api from "./api";
import { openAppLink } from "./appLinks.js";
import { useLocale } from "./LocaleProvider.jsx";
import { t } from "./i18n.js";
import { errorPresentation, errorText } from "./apiError.js";
import { WORD } from "./lanes.js";
import { onLive } from "./live.js";
import { ACCENT, BORDER, DIM, INK, PANEL } from "./theme.jsx";
const statusLabel = (status) => t(`Graph status: ${status}`);
const CONSOLE_HASH = "#console";
const RELATIONS = ["parent", "checklist", "project", "person", "skill"];
const STATUSES = ["open", "in_progress", "waiting", "done", "dropped"];
const colors = { task: "#496b89", project: "#74885d", person: "#9b7955", skill: "#86689a", group: "#667889" };
const graphHash = (state) => {
  const parts = [];
  if (state.focus) parts.push(`mode=local`, `task=${encodeURIComponent(state.focus)}`);
  else parts.push("mode=global");
  for (const key of ["since", "until", "status", "project"]) if (state[key]) parts.push(`${key}=${encodeURIComponent(state[key])}`);
  const relations = RELATIONS.filter((name) => state.relations.includes(name));
  if (relations.length !== RELATIONS.length) parts.push(`relations=${encodeURIComponent(relations.join(","))}`);
  if (state.group !== null && state.group !== undefined) parts.push(`group=${encodeURIComponent(state.group)}`);
  if (state.page > 1) parts.push(`page=${state.page}`);
  return `${CONSOLE_HASH}${parts.length ? `&${parts.join("&")}` : ""}`;
};
const parseHash = (hash) => {
  const params = new URLSearchParams(String(hash || "").replace(/^#console(?:&)?/, ""));
  const rawRelations = params.get("relations");
  const validRelations = rawRelations === null ? RELATIONS : rawRelations.split(",").filter((kind) => RELATIONS.includes(kind));
  const focus = params.get("mode") === "local" && /^\d+$/.test(params.get("task") || "") ? Number(params.get("task")) : null;
  const groupValue = params.get("group");
  const group = groupValue === null ? null : groupValue === "other" ? "other" : /^\d+$/.test(groupValue) ? Number(groupValue) : null;
  return {
    focus,
    since: params.get("since") || "",
    until: params.get("until") || "",
    status: STATUSES.includes(params.get("status")) ? params.get("status") : "",
    project: /^\d+$/.test(params.get("project") || "") ? Number(params.get("project")) : "",
    relations: validRelations,
    group,
    page: Math.max(1, Number(params.get("page")) || 1),
  };
};
const queryString = (state) => {
  const params = new URLSearchParams({ mode: state.focus ? "local" : "global" });
  if (state.focus) params.set("task_id", String(state.focus));
  if (state.since) params.set("since", state.since);
  if (state.until) params.set("until", state.until);
  if (state.status) params.set("status", state.status);
  if (state.project) params.set("project", String(state.project));
  if (state.relations.length !== RELATIONS.length) params.set("relations", state.relations.join(","));
  if (state.group !== null && state.group !== undefined) params.set("group", String(state.group));
  if (state.page > 1) params.set("page", String(state.page));
  return params.toString();
};
const labelOf = (node) => node.label || (node.type === "person" ? t("Incoming correspondent") : node.id === "group:other" ? t("Other groups") : node.type === "group" ? t("Uncategorized") : node.id);
const nodeTitle = (node) => node.type === "task" ? `${node.ref || `TQ-${String(node.task_id).padStart(4, "0")}`} · ${labelOf(node)}` : labelOf(node);
const edgeParts = (edge) => Array.isArray(edge) ? { kind: edge[0], source: edge[1], target: edge[2], count: edge[3] || 1 } : edge;

function GraphCanvas({ nodes, edges, focus, selected, onSelect }) {
  const { width, height, placed } = useMemo(() => {
    const sorted = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
    const columns = Math.min(10, Math.max(4, Math.ceil(Math.sqrt(sorted.length || 1))));
    const rows = Math.max(1, Math.ceil(sorted.length / columns));
    const width = Math.max(900, columns * 145 + 60), height = Math.max(560, rows * 100 + 50);
    const focusIndex = sorted.findIndex((node) => node.id === focus);
    const center = focusIndex >= 0 ? { col: Math.floor(columns / 2), row: Math.floor(rows / 2) } : null;
    const placed = {};
    let slot = 0;
    sorted.forEach((node, index) => {
      let cell;
      if (index === focusIndex) cell = center;
      else {
        while (center && slot === center.row * columns + center.col) slot += 1;
        cell = { col: slot % columns, row: Math.floor(slot / columns) };
        slot += 1;
      }
      placed[node.id] = { x: 45 + cell.col * 145, y: 40 + cell.row * 100 };
    });
    return { width, height, placed };
  }, [nodes, focus]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef(null);
  const edgeList = edges.map(edgeParts).filter((edge) => placed[edge.source] && placed[edge.target]);
  const reset = () => { setZoom(1); setPan({ x: 0, y: 0 }); };
  const startPan = (event) => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, pan }; };
  const movePan = (event) => {
    if (!drag.current || drag.current.id !== event.pointerId) return;
    const scale = event.currentTarget.getBoundingClientRect().width / width || 1;
    setPan({ x: drag.current.pan.x + (event.clientX - drag.current.x) / scale, y: drag.current.pan.y + (event.clientY - drag.current.y) / scale });
  };
  return <>
    <Box sx={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 0.5, py: 0.5 }} aria-label={t("Graph view controls")}>
      <Button size="small" aria-label={t("Zoom out")} onClick={() => setZoom((value) => Math.max(0.5, value - 0.15))}>−</Button>
      <Typography variant="caption" sx={{ color: DIM, minWidth: 42, textAlign: "center" }}>{Math.round(zoom * 100)}%</Typography>
      <Button size="small" aria-label={t("Zoom in")} onClick={() => setZoom((value) => Math.min(2.5, value + 0.15))}>+</Button>
      <Button size="small" onClick={reset}>{t("Fit graph")}</Button>
      <Button size="small" onClick={reset}>{t("Reset view")}</Button>
    </Box>
    <Box sx={{ width: "100%", overflow: "auto", border: `1px solid ${BORDER}`, borderRadius: 2, bgcolor: PANEL }}>
      <svg role="group" aria-label={t("Task relationship graph")} viewBox={`0 0 ${width} ${height}`} style={{ width: "100%", minWidth: 620, minHeight: 360, display: "block", touchAction: "none" }}
        onPointerMove={movePan} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <defs><marker id="task-graph-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8a98a4" /></marker></defs>
        <rect width={width} height={height} fill="transparent" onPointerDown={startPan} />
        <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
          {edgeList.map((edge, index) => {
            const from = placed[edge.source], to = placed[edge.target];
            return <g key={`${edge.kind}:${edge.source}:${edge.target}:${index}`} aria-hidden="true">
              <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="#a9b5bf" strokeWidth="1.5" markerEnd="url(#task-graph-arrow)" />
              {edge.count > 1 && <text x={(from.x + to.x) / 2} y={(from.y + to.y) / 2 - 4} textAnchor="middle" fontSize="11" fill={DIM}>{edge.count}</text>}
            </g>;
          })}
          {nodes.map((node) => {
            const point = placed[node.id];
            if (!point) return null;
            const active = selected === node.id, radius = node.type === "task" ? 23 : node.type === "group" ? 26 : 20;
            return <g key={node.id} role="button" tabIndex="0" aria-label={nodeTitle(node)} aria-pressed={active}
              onClick={() => onSelect(node)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(node); } }}
              style={{ cursor: "pointer", outline: "none" }}>
              <circle cx={point.x} cy={point.y} r={radius} fill={colors[node.type] || colors.task} stroke={active ? ACCENT : "white"} strokeWidth={active ? 4 : 2} />
              <text x={point.x} y={point.y + 4} textAnchor="middle" fontSize={node.type === "task" ? 10 : 9} fontWeight="700" fill="white" pointerEvents="none">
                {node.type === "task" ? `TQ-${String(node.task_id).padStart(4, "0")}` : node.type === "group" ? String(node.count) : node.type === "project" ? "P" : node.type === "person" ? "↗" : "S"}
              </text>
              <text x={point.x} y={point.y + radius + 15} textAnchor="middle" fontSize="11" fill={INK} pointerEvents="none">
                {labelOf(node).slice(0, 27)}{labelOf(node).length > 27 ? "…" : ""}
              </text>
            </g>;
          })}
        </g>
      </svg>
      {!nodes.length && <Typography sx={{ p: 2, color: DIM }}>{t("No graph nodes to display")}</Typography>}
    </Box>
  </>;
}

function ObsidianExport({ focus }) {
  const [status, setStatus] = useState(null);
  const [ticket, setTicket] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const read = useCallback(async () => {
    try { setStatus((await api.get("/api/obsidian/status")).data); }
    catch (e) { setError(errorText(errorPresentation(e, "Could not load Obsidian export status."))); }
  }, []);
  useEffect(() => { read(); }, [read]);
  const pending = ticket?.status === "queued" || ticket?.status === "running";
  useEffect(() => {
    if (!pending) return undefined;
    let active = true;
    let timer;
    const poll = async () => {
      try {
        const { data } = await api.get(`/api/obsidian/status?request_id=${encodeURIComponent(ticket.request_id)}`);
        if (!active) return;
        if (data.status === "queued" || data.status === "running") timer = setTimeout(poll, 750);
        else read();
        setTicket(data);
      } catch (e) {
        if (active) { setTicket(null); setError(errorText(errorPresentation(e, "Could not load Obsidian export status."))); }
      }
    };
    timer = setTimeout(poll, 750);
    return () => { active = false; clearTimeout(timer); };
  }, [pending, read, ticket?.request_id]);
  const sync = async (taskId) => {
    setBusy(true); setError("");
    try { setTicket((await api.post("/api/obsidian/sync", taskId ? { task_id: taskId } : {})).data); }
    catch (e) { setError(errorText(errorPresentation(e, "Could not request Obsidian export."))); }
    finally { setBusy(false); }
  };
  const counts = ticket?.counts || status?.last_result;
  return <Box sx={{ mt: 2, px: 1.5, py: 1, border: `1px solid ${BORDER}`, borderRadius: 2, bgcolor: PANEL }}>
    <Typography variant="subtitle2">{t("Obsidian task export")}</Typography>
    <Typography variant="body2" role="status">{pending ? t("Obsidian sync pending") : status?.running ? t("Obsidian sync running") : status?.enabled ? t("Task export enabled") : t("Task export is not enabled")}</Typography>
    {(error || ticket?.error || status?.last_error) && <Typography role="alert" color="error">{error || ticket?.error || status.last_error}</Typography>}
    {counts && !pending && <Typography variant="caption">{t("{created} created · {updated} updated · {skipped} skipped · {failed} failed", {
      created: counts.created || 0, updated: counts.updated || 0, skipped: counts.skipped || 0, failed: counts.failed || 0,
    })}</Typography>}
    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
      <Button size="small" onClick={() => openAppLink("connector=obsidian")}>{t("Configure Obsidian")}</Button>
      <Button size="small" onClick={read}>{t("Refresh export status")}</Button>
      <Button size="small" disabled={!status?.enabled || pending || busy} onClick={() => sync(null)}>{t("Sync all tasks")}</Button>
      {focus && <Button size="small" disabled={!status?.enabled || pending || busy} onClick={() => sync(focus)}>{t("Sync this task")}</Button>}
    </Box>
  </Box>;
}

export default function TaskGraphConsole({ onOpenTask, onOpenSkill, onNavigate }) {
  useLocale();
  const [state, setState] = useState(() => parseHash(window.location.hash));
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState(null);
  const [selected, setSelected] = useState(null);
  const [needle, setNeedle] = useState("");
  const [matches, setMatches] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const sequence = useRef(0);
  const searchSequence = useRef(0);
  const selectedBeforeLocal = useRef(null);
  const local = !!state.focus;
  const query = queryString(state);
  const updateState = useCallback((next, history = "replace") => {
    setState(next);
    onNavigate?.(graphHash(next), history);
  }, [onNavigate]);
  useEffect(() => {
    const sync = () => {
      if (window.location.hash !== CONSOLE_HASH && !window.location.hash.startsWith(`${CONSOLE_HASH}&`)) return;
      const next = parseHash(window.location.hash);
      setState(next);
      setSelected((current) => {
        if (next.focus) return null;
        if (!selectedBeforeLocal.current) return current;
        const previous = selectedBeforeLocal.current;
        selectedBeforeLocal.current = null;
        return previous;
      });
    };
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    window.addEventListener("tq-place", sync);
    return () => { window.removeEventListener("hashchange", sync); window.removeEventListener("popstate", sync); window.removeEventListener("tq-place", sync); };
  }, []);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true); setFailure(null);
    try {
      const { data } = await api.get(`/api/task-graph?${query}`);
      if (current !== sequence.current) return;
      setResult(data);
      setSelected((previous) => data.nodes?.some((node) => node.id === previous) ? previous : null);
    } catch (error) {
      if (current !== sequence.current) return;
      setResult(null);
      setFailure(error?.response?.status === 404 ? "missing" : errorText(errorPresentation(error, "The relationship graph could not be loaded.")));
    } finally { if (current === sequence.current) setLoading(false); }
  }, [query]);
  useEffect(() => { load(); return () => { sequence.current += 1; }; }, [load]);
  useEffect(() => onLive(["task-changed", "feed-changed"], load, { wait: 150, max: 1000 }), [load]);
  useEffect(() => {
    if (!needle.trim()) { setMatches([]); setSearchError(false); setSearching(false); return undefined; }
    const current = ++searchSequence.current;
    const timer = setTimeout(async () => {
      setSearching(true); setSearchError(false);
      try {
        const { data } = await api.get(`/api/tasks?q=${encodeURIComponent(needle.trim())}`);
        if (searchSequence.current !== current) return;
        setMatches((data.data || []).slice(0, 10));
      } catch {
        if (searchSequence.current === current) { setMatches([]); setSearchError(true); }
      } finally { if (searchSequence.current === current) setSearching(false); }
    }, 250);
    return () => { clearTimeout(timer); if (searchSequence.current === current) searchSequence.current += 1; };
  }, [needle]);
  const filterChange = (key, value) => {
    const next = { ...state, [key]: value };
    if (key === "group") next.page = 1;
    else if (key !== "page") { next.group = null; next.page = 1; }
    updateState(next, key === "group" ? "push" : "replace");
  };
  const toggleRelation = (kind) => {
    const relations = state.relations.includes(kind) ? state.relations.filter((item) => item !== kind) : [...state.relations, kind];
    filterChange("relations", relations);
  };
  const selectNode = (node) => {
    setSelected(node.id);
    if (node.type === "group") filterChange("group", node.id === "group:other" ? "other" : (node.project_id ?? 0));
  };
  const focusTask = (id, history = "push") => {
    if (!state.focus) selectedBeforeLocal.current = selectedNode?.type === "task" ? selectedNode.id : `task:${id}`;
    const next = { ...state, focus: Number(id), group: null, page: 1 };
    updateState(next, history);
    setNeedle(""); setMatches([]); setSelected(`task:${id}`);
  };
  const graphNodes = result?.nodes || [];
  const graphEdges = (result?.edges || []).map(edgeParts);
  const visibleTasks = result?.tasks || [];
  const canPage = state.group !== null && state.group !== "other" && !!result?.tasks;
  const pages = Math.max(1, Math.ceil(((state.group === "other" ? result?.group_count : result?.task_count) || 0) / 50));
  const selectedNode = graphNodes.find((node) => node.id === selected);
  const projectOptions = useMemo(() => {
    const all = [...(result?.groups || []), ...graphNodes].filter((node) => node.type === "project" || node.type === "group");
    const byId = new Map();
    all.forEach((node) => { if (node.project_id) byId.set(node.project_id, node.label || `#${node.project_id}`); });
    return [...byId].sort(([a], [b]) => a - b);
  }, [result, graphNodes]);
  const openSelected = () => {
    if (selectedNode?.type === "task") onOpenTask?.(selectedNode.task_id);
    if (selectedNode?.type === "skill") onOpenSkill?.(selectedNode.slug);
  };
  const hasScopeFilter = !!(state.since || state.until || state.status || state.project);
  const emptyWorkspace = !!result && !local && !state.group && !hasScopeFilter && result.task_count === 0;
  const noMatches = !!result && !local && !state.group && hasScopeFilter && result.task_count === 0;
  const emptyGraph = !!result && !emptyWorkspace && !noMatches && !graphNodes.length && !visibleTasks.length && !result.groups?.length;
  const typeNames = { parent: t("Parent and child"), checklist: t("Checklist link"), project: t("Confirmed project"), person: t("Incoming correspondent"), skill: t("Published skill") };
  const relatedTasks = selectedNode ? [...new Set(graphEdges.flatMap((edge) => edge.source === selectedNode.id ? [edge.target] : edge.target === selectedNode.id ? [edge.source] : []))]
    .map((id) => graphNodes.find((node) => node.id === id)).filter((node) => node?.type === "task") : [];
  return <Box data-tq-task-graph-console="" sx={{ maxWidth: 1500, mx: "auto", px: { xs: 0.5, md: 1.5 }, pb: 5 }}>
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5, flexWrap: "wrap" }}>
      <AccountTreeIcon sx={{ color: ACCENT }} />
      <Typography component="h1" sx={{ color: INK, fontSize: 21, fontWeight: 700, flex: 1 }}>{t("Control center")}</Typography>
      <Button size="small" startIcon={<RefreshIcon />} onClick={load} disabled={loading}>{t("Refresh")}</Button>
    </Box>
    <Box sx={{ display: "flex", gap: 1, mb: 1.5, flexWrap: "wrap", alignItems: "center" }}>
      {local ? <>
        <Button size="small" variant="outlined" onClick={() => updateState({ ...state, focus: null, group: null, page: 1 }, "push")}>{t("Back to global")}</Button>
        <Typography sx={{ color: DIM, fontSize: 13 }}>{t("Local graph for task {task}", { task: `TQ-${String(state.focus).padStart(4, "0")}` })}</Typography>
      </> : <>
        {state.group !== null && <Button size="small" variant="outlined" onClick={() => filterChange("group", null)}>{t("Back to global")}</Button>}
        <Typography sx={{ color: INK, fontWeight: 600, fontSize: 14 }}>{result?.mode === "overview" ? t("Global overview (grouped)") : t("Global task graph")}</Typography>
        <Typography sx={{ color: DIM, fontSize: 12.5 }}>{t("All readable tasks · all dates · all statuses")}</Typography>
      </>}
      <Box sx={{ flex: 1 }} />
      <TextField size="small" label={t("Find a task by number or title")} value={needle} onChange={(event) => setNeedle(event.target.value)} sx={{ minWidth: { xs: "100%", sm: 270 } }} inputProps={{ "aria-label": t("Find a task by number or title") }} />
      {(searching || matches.length > 0 || searchError) && <Box role="listbox" aria-label={t("Task search results")} sx={{ width: "100%", display: "flex", gap: 0.5, flexWrap: "wrap" }}>
        {searching && <CircularProgress size={16} />}
        {searchError && <Typography role="alert" sx={{ color: "error.main", fontSize: 12 }}>{t("Task search failed. Try again.")}</Typography>}
        {matches.map((task) => <Button key={task.TaskId} role="option" size="small" variant="outlined" onClick={() => focusTask(task.TaskId)}>{task.ref || `TQ-${String(task.TaskId).padStart(4, "0")}`} · {task.Title}</Button>)}
      </Box>}
    </Box>
    {!local && <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center", p: 1, mb: 1.5, border: `1px solid ${BORDER}`, borderRadius: 2, bgcolor: PANEL }}>
      <TextField size="small" type="date" label={t("Created from")} value={state.since} onChange={(event) => filterChange("since", event.target.value)} InputLabelProps={{ shrink: true }} sx={{ width: 160 }} />
      <TextField size="small" type="date" label={t("Created through")} value={state.until} onChange={(event) => filterChange("until", event.target.value)} InputLabelProps={{ shrink: true }} sx={{ width: 160 }} />
      <Select size="small" displayEmpty value={state.status} onChange={(event) => filterChange("status", event.target.value)} SelectDisplayProps={{ "aria-label": t("Task status filter") }} sx={{ minWidth: 150 }}>
        <MenuItem value="">{t("All statuses")}</MenuItem>{STATUSES.map((status) => <MenuItem key={status} value={status}>{statusLabel(status)}</MenuItem>)}
      </Select>
      <Select size="small" displayEmpty value={state.project} onChange={(event) => filterChange("project", event.target.value)} SelectDisplayProps={{ "aria-label": t("Confirmed project filter") }} sx={{ minWidth: 180 }}>
        <MenuItem value="">{t("All confirmed projects")}</MenuItem>{projectOptions.map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
      </Select>
      <Box sx={{ width: "100%", display: "flex", gap: { xs: 0, sm: 1.25 }, flexWrap: "wrap" }}>
        {RELATIONS.map((kind) => <FormControlLabel key={kind} sx={{ mr: 1, "& .MuiFormControlLabel-label": { fontSize: 12, color: DIM } }} control={<Checkbox size="small" checked={state.relations.includes(kind)} onChange={() => toggleRelation(kind)} />} label={typeNames[kind]} />)}
      </Box>
      {(state.since || state.until || state.status || state.project || state.relations.length !== RELATIONS.length) && <Button size="small" onClick={() => updateState({ ...state, since: "", until: "", status: "", project: "", relations: RELATIONS, group: null, page: 1 }, "replace")}>{t(noMatches ? "Reset to all tasks" : "Clear filters")}</Button>}
    </Box>}
    {local && <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", p: 1, mb: 1.5, border: `1px solid ${BORDER}`, borderRadius: 2, bgcolor: PANEL }}>
      {RELATIONS.map((kind) => <FormControlLabel key={kind} sx={{ mr: 1, "& .MuiFormControlLabel-label": { fontSize: 12, color: DIM } }} control={<Checkbox size="small" checked={state.relations.includes(kind)} onChange={() => toggleRelation(kind)} />} label={typeNames[kind]} />)}
    </Box>}
    <Box aria-live="polite" sx={{ minHeight: 28, mb: 0.75 }}>
      {loading && <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: DIM }}><CircularProgress size={15} /><Typography variant="caption">{t("Loading relationships…")}</Typography></Box>}
      {failure && <Box role="alert" sx={{ display: "flex", alignItems: "center", gap: 1, color: "error.main" }}><Typography>{failure === "missing" ? t("This task no longer exists or is not available.") : failure}</Typography><Button size="small" onClick={load}>{t("Retry")}</Button></Box>}
      {emptyWorkspace && <Typography role="status" sx={{ color: DIM }}>{t("No tasks are available in this workspace.")}</Typography>}
      {noMatches && <Typography role="status" sx={{ color: DIM }}>{t("No tasks match these filters.")}</Typography>}
      {emptyGraph && !loading && <Typography role="status" sx={{ color: DIM }}>{local ? t("No relationships for this task.") : t("No relationships to display in this group.")}</Typography>}
      {result && !local && <Typography data-tq-graph-counts="" sx={{ color: DIM, fontSize: 12.5 }}>
        {t("{tasks} matching tasks · {nodes} displayed nodes · {edges} displayed relationships", { tasks: result.task_count || 0, nodes: result.nodes?.length || 0, edges: result.edges?.length || 0 })}
        {result.omitted_relations && <> · {t("Some relationships are not expanded")}</>}
      </Typography>}
    </Box>
    {result && <>
      {result.omitted_relations && <Typography role="status" sx={{ color: DIM, fontSize: 12, mb: 1 }}>{t("Some relationships are not expanded; their absence here does not mean they do not exist.")}</Typography>}
      {state.group === "other" && result.groups?.length > 0 && <Box sx={{ mb: 1.5, p: 1, border: `1px solid ${BORDER}`, borderRadius: 2 }}>
        <Typography sx={{ fontWeight: 600, mb: 0.5 }}>{t("Other project groups")}</Typography>
        {result.groups.map((group) => <Button key={group.id} size="small" onClick={() => filterChange("group", group.project_id)}>{group.label || t("Uncategorized")} · {group.count}</Button>)}
        {pages > 1 && <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 1 }}><Button size="small" disabled={state.page <= 1} onClick={() => filterChange("page", state.page - 1)}>{t("Previous")}</Button><Typography variant="caption">{t("Page {page} of {pages}", { page: state.page, pages })}</Typography><Button size="small" disabled={state.page >= pages} onClick={() => filterChange("page", state.page + 1)}>{t("Next")}</Button></Box>}
      </Box>}
      {canPage && visibleTasks.length > 0 && <Box sx={{ mb: 1.5, p: 1, border: `1px solid ${BORDER}`, borderRadius: 2 }}>
        <Typography sx={{ fontWeight: 600, mb: 0.5 }}>{t("Tasks in this group")}</Typography>
        {visibleTasks.map((task) => <Button key={task.id} size="small" onClick={() => focusTask(task.task_id, "push")}>{`TQ-${String(task.task_id).padStart(4, "0")} · ${task.label}`}</Button>)}
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 1 }}><Button size="small" disabled={state.page <= 1} onClick={() => filterChange("page", state.page - 1)}>{t("Previous")}</Button><Typography variant="caption">{t("Page {page} of {pages}", { page: state.page, pages })}</Typography><Button size="small" disabled={state.page >= pages} onClick={() => filterChange("page", state.page + 1)}>{t("Next")}</Button></Box>
      </Box>}
      {result.nodes?.length > 0 && <GraphCanvas nodes={result.nodes} edges={result.edges || []} focus={local ? `task:${state.focus}` : null} selected={selected} onSelect={selectNode} />}
      {result.nodes?.length > 0 && <Box sx={{ mt: 1.5, display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) minmax(260px, 0.42fr)" }, gap: 1.5 }}>
        <Box sx={{ p: 1.25, border: `1px solid ${BORDER}`, borderRadius: 2, bgcolor: PANEL }}>
          <Typography sx={{ fontWeight: 600, mb: 0.75 }}>{t("Relationship list")}</Typography>
          <Box role="list" aria-label={t("Graph nodes")} sx={{ maxHeight: 270, overflow: "auto" }}>
            {result.nodes.map((node) => <Box key={node.id} role="listitem" sx={{ display: "flex", alignItems: "center", gap: 0.75, py: 0.25 }}>
              <Button size="small" aria-pressed={selected === node.id} onClick={() => selectNode(node)} sx={{ justifyContent: "flex-start", textAlign: "left", textTransform: "none", minWidth: 0, flex: 1, color: INK }}>
                <Box component="span" sx={{ width: 9, height: 9, borderRadius: 9, bgcolor: colors[node.type] || colors.task, mr: 0.75, flexShrink: 0 }} />
                {nodeTitle(node)}{node.status ? ` · ${local && WORD[node.state] ? t(WORD[node.state]) : statusLabel(node.status)}` : ""}{node.count ? ` · ${node.count}` : ""}
              </Button>
              {node.type === "task" && <Button size="small" onClick={() => focusTask(node.task_id)}>{t("View local graph")}</Button>}
            </Box>)}
          </Box>
          <Typography sx={{ fontWeight: 600, mt: 1, mb: 0.5 }}>{t("Graph relationships")}</Typography>
          <Box role="list" aria-label={t("Graph relationships")} sx={{ maxHeight: 230, overflow: "auto" }}>
            {graphEdges.map((edge, index) => {
              const from = graphNodes.find((node) => node.id === edge.source), to = graphNodes.find((node) => node.id === edge.target);
              if (!from || !to) return null;
              return <Box key={`${edge.kind}:${edge.source}:${edge.target}:${index}`} role="listitem">
                <Button size="small" onClick={() => selectNode(from)} sx={{ justifyContent: "flex-start", textAlign: "left", textTransform: "none", color: INK }}>
                  {nodeTitle(from)} · {t(`Graph relation: ${edge.kind}`)} → {nodeTitle(to)}{edge.count > 1 ? ` · ${edge.count}` : ""}
                </Button>
              </Box>;
            })}
          </Box>
        </Box>
        <Box aria-label={t("Selected node details")} sx={{ p: 1.25, border: `1px solid ${BORDER}`, borderRadius: 2, bgcolor: PANEL }}>
          <Typography sx={{ fontWeight: 600, mb: 0.75 }}>{t("Selected node")}</Typography>
          {selectedNode ? <>
            <Typography sx={{ color: INK, fontSize: 14 }}>{nodeTitle(selectedNode)}</Typography>
            <Typography sx={{ color: DIM, fontSize: 12, mt: 0.5 }}>{t("Graph node type: {type}", { type: t(`Graph type: ${selectedNode.type}`) })}</Typography>
            {relatedTasks.length > 0 && <Box sx={{ mt: 1 }}>
              <Typography sx={{ color: DIM, fontSize: 12, mb: 0.5 }}>{t("Related tasks")}</Typography>
              <Box role="list" aria-label={t("Related tasks")} sx={{ maxHeight: 180, overflow: "auto" }}>
                {relatedTasks.map((task) => <Box key={task.id} role="listitem">
                  <Button size="small" onClick={() => onOpenTask?.(task.task_id)} sx={{ textAlign: "left", textTransform: "none" }}>
                    {nodeTitle(task)}
                  </Button>
                </Box>)}
              </Box>
            </Box>}
            {selectedNode.type === "project" && <Button size="small" sx={{ mt: 1 }} onClick={() => filterChange("project", selectedNode.project_id)}>{t("Show tasks for project")}</Button>}
            {selectedNode.type === "group" && <Button size="small" sx={{ mt: 1 }} onClick={() => selectNode(selectedNode)}>{t("Explore group")}</Button>}
            {selectedNode.type === "task" && <Button size="small" sx={{ mt: 1 }} onClick={openSelected}>{t("Open task")}</Button>}
            {selectedNode.type === "skill" && <Button size="small" sx={{ mt: 1 }} onClick={openSelected}>{t("Open published skill")}</Button>}
          </> : <Typography sx={{ color: DIM, fontSize: 12.5 }}>{t("Select a graph node to see its available navigation.")}</Typography>}
        </Box>
      </Box>}
    </>}
    <ObsidianExport focus={state.focus} />
    <Box component="nav" aria-label={t("Taskuary tools")} sx={{ mt: 1, display: "flex", flexWrap: "wrap", gap: 1 }}>
      <Button size="small" onClick={() => openAppLink("connector=knowledge")}>{t("Knowledge base")}</Button>
      <Button size="small" onClick={() => openAppLink("skills=library")}>{t("Skills")}</Button>
      <Button size="small" onClick={() => openAppLink("report=reports")}>{t("Reports")}</Button>
    </Box>
  </Box>;
}
