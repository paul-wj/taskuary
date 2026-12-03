import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, Typography } from "@mui/material";
import ForceGraph3D from "react-force-graph-3d";
import { BufferGeometry, CanvasTexture, Float32BufferAttribute, Group, Mesh, MeshLambertMaterial, Points, PointsMaterial, SphereGeometry, Sprite, SpriteMaterial } from "three";
import { t } from "./i18n.js";

// The scene is a fixed night sky: three.js needs literal colours and the labels are drawn light-on-dark, so it does not follow the page theme.
const COLORS = { task: "#5aa9e6", project: "#9bd16b", person: "#f2b36b", skill: "#c58be8", group: "#8fa3b8" };
const SELECTED = "#ffd166", LINK = "#7f93a8", LINK_HOT = "#ffd166";
const SKY = "radial-gradient(ellipse at 50% 38%, #18284a 0%, #0b1224 58%, #04060c 100%)";
const CHIP = { color: "#e6edf7", bgcolor: "rgba(15,23,42,.7)", border: "1px solid rgba(148,163,184,.4)", minWidth: 0, textTransform: "none", "&:hover": { bgcolor: "rgba(30,41,59,.9)" }, "&[aria-pressed=true]": { bgcolor: "rgba(70,130,220,.6)" } };
const TYPES = ["task", "project", "person", "skill", "group"];
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const radiusOf = (node) => node.type === "group" ? Math.min(16, 7 + Math.sqrt(node.count || 1) * 0.7) : node.type === "project" ? 8 : node.type === "task" ? 6 : 5.5;
const ends = (link) => [link.source?.id ?? link.source, link.target?.id ?? link.target];

const labelSprite = (text, cache) => {
  let entry = cache.get(text);
  if (!entry) {
    const font = "600 28px system-ui, 'Segoe UI', 'Microsoft YaHei', sans-serif";
    const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 24, h = 44;
    canvas.width = w; canvas.height = h;
    ctx.font = font; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.lineWidth = 6; ctx.strokeStyle = "rgba(6,10,20,.9)"; ctx.strokeText(text, w / 2, h / 2);
    ctx.fillStyle = "#f4f7fb"; ctx.fillText(text, w / 2, h / 2);
    entry = { texture: new CanvasTexture(canvas), aspect: w / h };
    cache.set(text, entry);
  }
  const sprite = new Sprite(new SpriteMaterial({ map: entry.texture, transparent: true, depthWrite: false }));
  sprite.scale.set(entry.aspect * 5, 5, 1);
  return sprite;
};

// Labels come from mail/chat/tracker text, so every tooltip string is escaped before the library inserts it as HTML.
export default function TaskGraph3D({ nodes, edges, focus, selected, onSelect, titleOf, edgeParts }) {
  const shell = useRef(null), holder = useRef(null), graph = useRef(null), fitted = useRef(false), picked = useRef(null), labels = useRef(new Map());
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hovered, setHovered] = useState(null);
  const [spin, setSpin] = useState(false);
  const [showLabels, setShowLabels] = useState(() => nodes.length <= 120);
  const [fullscreen, setFullscreen] = useState(false);
  const data = useMemo(() => {
    const ids = new Set(nodes.map((node) => node.id));
    return {
      nodes: nodes.map((node) => ({ id: node.id, type: node.type, count: node.count, title: titleOf(node), ...(node.id === focus ? { fx: 0, fy: 0, fz: 0 } : {}) })),
      links: edges.map(edgeParts).filter((edge) => ids.has(edge.source) && ids.has(edge.target))
        .map((edge) => ({ source: edge.source, target: edge.target, kind: edge.kind, count: edge.count })),
    };
  }, [nodes, edges, focus, titleOf, edgeParts]);
  const around = useMemo(() => {
    const map = new Map(data.nodes.map((node) => [node.id, new Set([node.id])]));
    data.links.forEach((link) => { map.get(link.source)?.add(link.target); map.get(link.target)?.add(link.source); });
    return map;
  }, [data]);
  const lit = hovered || selected, related = lit ? around.get(lit) : null;

  useEffect(() => { fitted.current = false; }, [data]);
  useEffect(() => {
    const element = holder.current;
    if (!element) return undefined;
    const measure = () => setSize({ width: Math.floor(element.clientWidth), height: Math.floor(element.clientHeight) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const change = () => setFullscreen(document.fullscreenElement === shell.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  useEffect(() => {
    const cache = labels.current;
    return () => { graph.current?._destructor?.(); cache.forEach((entry) => entry.texture.dispose()); cache.clear(); };
  }, []);
  const ready = size.width > 0 && size.height > 0;
  useEffect(() => {
    const scene = ready ? graph.current?.scene?.() : null;
    if (!scene) return undefined;
    const count = 900, positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const theta = Math.random() * Math.PI * 2, phi = Math.acos(2 * Math.random() - 1), radius = 1200 + Math.random() * 900;
      positions.set([radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi)], i * 3);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    const material = new PointsMaterial({ color: "#9fb4cf", size: 2, sizeAttenuation: false, transparent: true, opacity: 0.75, depthWrite: false });
    const stars = new Points(geometry, material);
    scene.add(stars);
    return () => { scene.remove(stars); geometry.dispose(); material.dispose(); };
  }, [ready]);

  const orbit = useCallback((yaw, pitch) => {
    const g = graph.current;
    if (!g) return;
    const camera = g.camera(), target = g.controls().target, offset = camera.position.clone().sub(target);
    offset.applyAxisAngle(camera.up, yaw);
    if (pitch) offset.applyAxisAngle(camera.up.clone().cross(offset).normalize(), pitch);
    camera.position.copy(offset.add(target));
  }, []);
  const zoom = useCallback((factor) => {
    const g = graph.current;
    if (!g) return;
    const camera = g.camera(), target = g.controls().target, offset = camera.position.clone().sub(target);
    const length = Math.min(4000, Math.max(30, offset.length() * factor));
    camera.position.copy(offset.setLength(length).add(target));
  }, []);
  const fit = useCallback(() => { graph.current?.zoomToFit(600, 60); }, []);
  const fly = useCallback((node) => {
    const g = graph.current;
    if (!g || !node || node.x === undefined) return;
    const distance = 140, from = Math.hypot(node.x, node.y, node.z), ratio = 1 + distance / (from || 1);
    g.cameraPosition(from < 1 ? { x: 0, y: 0, z: distance } : { x: node.x * ratio, y: node.y * ratio, z: node.z * ratio }, node, 900);
  }, []);
  useEffect(() => {
    if (!spin) return undefined;
    let frame = 0;
    const tick = () => { orbit(0.0035, 0); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [spin, orbit]);
  useEffect(() => {
    if (!selected || picked.current === selected) { picked.current = null; return; }
    fly(data.nodes.find((node) => node.id === selected));
  }, [selected, data, fly]);

  const pick = useCallback((node) => {
    const original = nodes.find((item) => item.id === node.id);
    if (!original) return;
    picked.current = node.id;
    onSelect(original);
    fly(node);
  }, [nodes, onSelect, fly]);
  const nodeObject = useCallback((node) => {
    const active = node.id === selected, dim = !!hovered && !related?.has(node.id), radius = radiusOf(node) * (active ? 1.35 : 1);
    const color = active ? SELECTED : COLORS[node.type] || COLORS.task;
    const group = new Group();
    group.add(new Mesh(new SphereGeometry(radius, 22, 16), new MeshLambertMaterial({ color, emissive: color, emissiveIntensity: active ? 0.6 : 0.22, transparent: true, opacity: dim ? 0.18 : 1 })));
    if (showLabels || active || (hovered && related?.has(node.id))) {
      const title = node.title.length > 30 ? `${node.title.slice(0, 29)}…` : node.title;
      const sprite = labelSprite(title, labels.current);
      sprite.position.y = -(radius + 5);
      sprite.material.opacity = dim ? 0.15 : 1;
      group.add(sprite);
    }
    return group;
  }, [selected, hovered, related, showLabels]);
  const isHot = useCallback((link) => {
    if (!lit) return false;
    const [from, to] = ends(link);
    return from === lit || to === lit;
  }, [lit]);
  const onKeyDown = (event) => {
    if (event.target !== event.currentTarget) return;
    const moves = { ArrowLeft: () => orbit(-0.12, 0), ArrowRight: () => orbit(0.12, 0), ArrowUp: () => orbit(0, 0.12), ArrowDown: () => orbit(0, -0.12), "+": () => zoom(0.8), "=": () => zoom(0.8), "-": () => zoom(1.25), Home: fit };
    if (!moves[event.key]) return;
    event.preventDefault();
    moves[event.key]();
  };
  const toggleFullscreen = () => { if (document.fullscreenElement) document.exitFullscreen?.(); else shell.current?.requestFullscreen?.(); };
  const selectedNode = selected ? data.nodes.find((node) => node.id === selected) : null;

  return <Box ref={shell} data-tq-task-graph-3d role="group" tabIndex={0} onKeyDown={onKeyDown} onPointerDown={() => setSpin(false)}
    aria-label={t("3D task relationship graph. Use Browse nodes for keyboard access.")}
    sx={{ position: "relative", width: "100%", height: fullscreen ? "100vh" : "clamp(480px, 68vh, 780px)", overflow: "hidden", borderRadius: fullscreen ? 0 : 2, background: SKY, border: "1px solid rgba(100,120,160,.35)", outlineOffset: 2 }}>
    <Box ref={holder} aria-hidden="true" sx={{ position: "absolute", inset: 0 }}>
      {ready && <ForceGraph3D ref={graph} graphData={data} width={size.width} height={size.height}
        backgroundColor="rgba(0,0,0,0)" showNavInfo={false} rendererConfig={{ antialias: true, alpha: true }}
        nodeId="id" nodeThreeObject={nodeObject} nodeLabel={(node) => escapeHtml(node.title)}
        linkColor={(link) => isHot(link) ? LINK_HOT : LINK} linkOpacity={lit ? 0.7 : 0.5}
        linkWidth={(link) => Math.min(4, 0.6 + Math.log2(link.count || 1)) + (isHot(link) ? 0.6 : 0)}
        linkDirectionalArrowLength={4} linkDirectionalArrowRelPos={1}
        linkDirectionalParticles={(link) => isHot(link) ? 3 : 0} linkDirectionalParticleWidth={1.8} linkDirectionalParticleSpeed={0.006}
        onNodeClick={pick} onNodeHover={(node) => setHovered(node ? node.id : null)}
        onBackgroundClick={() => setHovered(null)} onEngineStop={() => { if (!fitted.current) { fitted.current = true; fit(); } }} cooldownTicks={150} />}
    </Box>
    <Box role="toolbar" aria-label={t("Graph view controls")} sx={{ position: "absolute", top: 10, left: { xs: 10, sm: 110 }, right: 10, display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 0.5, pointerEvents: "none", "& > button": { pointerEvents: "auto" } }}>
      <Button size="small" sx={CHIP} aria-label={t("Zoom out")} onClick={() => zoom(1.25)}>−</Button>
      <Button size="small" sx={CHIP} aria-label={t("Zoom in")} onClick={() => zoom(0.8)}>+</Button>
      <Button size="small" sx={CHIP} onClick={fit}>{t("Fit graph")}</Button>
      <Button size="small" sx={CHIP} disabled={!selectedNode} onClick={() => fly(selectedNode)}>{t("Focus selected node")}</Button>
      <Button size="small" sx={CHIP} aria-pressed={spin} onClick={() => setSpin((value) => !value)}>{t("Auto-rotate")}</Button>
      <Button size="small" sx={CHIP} aria-pressed={showLabels} onClick={() => setShowLabels((value) => !value)}>{t("Node labels")}</Button>
      <Button size="small" sx={CHIP} aria-pressed={fullscreen} onClick={toggleFullscreen}>{t("Full screen")}</Button>
    </Box>
    <Box aria-hidden="true" sx={{ position: "absolute", left: 12, top: { xs: 96, sm: 10 }, display: "flex", flexDirection: "column", gap: 0.4, pointerEvents: "none" }}>
      {TYPES.map((type) => <Box key={type} sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
        <Box sx={{ width: 9, height: 9, borderRadius: "50%", bgcolor: COLORS[type] }} />
        <Typography sx={{ color: "#c3cfe0", fontSize: 11 }}>{t(`Graph type: ${type}`)}</Typography>
      </Box>)}
    </Box>
    <Typography aria-hidden="true" sx={{ position: "absolute", left: 12, bottom: 8, right: 12, color: "#8fa0b8", fontSize: 11, pointerEvents: "none" }}>
      {t("Drag to rotate, right-drag to pan, scroll to zoom, click a node to fly to it. Arrow keys and + / - also work.")}
    </Typography>
  </Box>;
}