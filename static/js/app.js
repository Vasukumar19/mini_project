/**
 * app.js — SmartTraffic City Management System
 * Google Maps-style canvas renderer + WebSocket real-time updates
 *
 * Architecture:
 *   CityMap     — canvas drawing, zoom/pan, road rendering
 *   Animator    — smooth ambulance movement (requestAnimationFrame)
 *   SignalLayer — traffic light state rendering
 *   Dashboard   — sidebar controls, metrics, charts
 *   SocketClient— Flask-SocketIO connection + event routing
 */

"use strict";

// ═══════════════════════════════════════════════════════════════════════════
//  GLOBAL STATE
// ═══════════════════════════════════════════════════════════════════════════
const G = {
  socket: null,
  city: null,           // {nodes, edges, rows, cols}
  tick: 0,
  weather: "clear",
  ambulances: [],       // latest tick data
  signals: {},          // latest signal snapshot
  incidents: [],        // active incidents
  metrics: {},

  // Canvas transform (pan + zoom)
  tx: 60, ty: 60, scale: 1.0,

  // Smooth ambulance positions (interpolated)
  ambPositions: {},     // amb_id -> {x, y, tx, ty, path, severity, status}
  routeDash: 0,         // animated dash offset

  // Incident markers
  incidentEdges: new Set(),

  // Charts
  responseChart: null,
  throughputChart: null,
};

// ═══════════════════════════════════════════════════════════════════════════
//  CANVAS SETUP
// ═══════════════════════════════════════════════════════════════════════════
const canvas = document.getElementById("mapCanvas");
const ctx    = canvas.getContext("2d");

function resizeCanvas() {
  const wrapper = document.getElementById("mapWrapper");
  const rect    = wrapper.getBoundingClientRect();
  canvas.width  = rect.width;
  canvas.height = rect.height;
}
window.addEventListener("resize", () => { resizeCanvas(); drawFrame(); });
resizeCanvas();

// ── Coordinate transform helpers ──────────────────────────────────────────
function worldToScreen(wx, wy) {
  return { x: wx * G.scale + G.tx, y: wy * G.scale + G.ty };
}
function screenToWorld(sx, sy) {
  return { x: (sx - G.tx) / G.scale, y: (sy - G.ty) / G.scale };
}

// ═══════════════════════════════════════════════════════════════════════════
//  ZOOM / PAN
// ═══════════════════════════════════════════════════════════════════════════
const SCALE_MIN = 0.18, SCALE_MAX = 3.5;

function applyZoom(delta, cx, cy) {
  const newScale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, G.scale * (1 + delta)));
  const factor   = newScale / G.scale;
  G.tx = cx - factor * (cx - G.tx);
  G.ty = cy - factor * (cy - G.ty);
  G.scale = newScale;
}
function zoomIn()    { applyZoom( 0.18, canvas.width / 2, canvas.height / 2); }
function zoomOut()   { applyZoom(-0.18, canvas.width / 2, canvas.height / 2); }
function resetView() {
  G.scale = 0.72;
  if (G.city) {
    const maxX = G.city.cols * 70 + 60;
    const maxY = G.city.rows * 70 + 60;
    G.tx = (canvas.width  - maxX * G.scale) / 2;
    G.ty = (canvas.height - maxY * G.scale) / 2;
  } else { G.tx = 40; G.ty = 40; }
}

// Mouse wheel zoom
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const rect   = canvas.getBoundingClientRect();
  const cx = e.clientX - rect.left;
  const cy = e.clientY - rect.top;
  applyZoom(-e.deltaY * 0.001, cx, cy);
}, { passive: false });

// Mouse drag pan
let _drag = null;
canvas.addEventListener("mousedown", (e) => {
  _drag = { sx: e.clientX, sy: e.clientY, tx: G.tx, ty: G.ty };
});
canvas.addEventListener("mousemove", (e) => {
  if (!_drag) return;
  G.tx = _drag.tx + (e.clientX - _drag.sx);
  G.ty = _drag.ty + (e.clientY - _drag.sy);
});
canvas.addEventListener("mouseup",   () => { _drag = null; });
canvas.addEventListener("mouseleave",() => { _drag = null; });

// Touch support
let _lastTouchDist = 0;
canvas.addEventListener("touchstart", (e) => {
  if (e.touches.length === 1) {
    const t = e.touches[0];
    _drag = { sx: t.clientX, sy: t.clientY, tx: G.tx, ty: G.ty };
  } else if (e.touches.length === 2) {
    _drag = null;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    _lastTouchDist = Math.hypot(dx, dy);
  }
}, { passive: true });
canvas.addEventListener("touchmove", (e) => {
  e.preventDefault();
  if (e.touches.length === 1 && _drag) {
    const t = e.touches[0];
    G.tx = _drag.tx + (t.clientX - _drag.sx);
    G.ty = _drag.ty + (t.clientY - _drag.sy);
  } else if (e.touches.length === 2) {
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.hypot(dx, dy);
    const cxW  = (e.touches[0].clientX + e.touches[1].clientX) / 2;
    const cyW  = (e.touches[0].clientY + e.touches[1].clientY) / 2;
    const rect = canvas.getBoundingClientRect();
    applyZoom((dist - _lastTouchDist) * 0.003, cxW - rect.left, cyW - rect.top);
    _lastTouchDist = dist;
  }
}, { passive: false });
canvas.addEventListener("touchend", () => { _drag = null; }, { passive: true });

// ═══════════════════════════════════════════════════════════════════════════
//  COLORS
// ═══════════════════════════════════════════════════════════════════════════
const COLOR = {
  bgMap:        "#0d1117",
  roadMinor:    "#1e2a3a",
  roadArtery:   "#253548",
  roadSelected: "#3b82f6",
  routeLine:    "#3b82f6",
  routeGlow:    "rgba(59,130,246,0.25)",
  sigGreen:     "#22c55e",
  sigRed:       "#ef4444",
  sigYellow:    "#facc15",
  sigEmergency: "#00ffcc",
  corridorGlow: "rgba(0,255,200,0.18)",
  ambulance:    "#ef4444",
  ambPulse:     "rgba(239,68,68,0.3)",
  incident:     "#f97316",
  districtTxt:  "rgba(148,163,184,0.22)",
  nodeIdle:     "rgba(148,163,184,0.10)",
};

function densityColor(density) {
  // Green → Yellow → Red gradient
  const r = Math.round(34  + density * 221);
  const g = Math.round(197 - density * 162);
  const b = 38;
  const a = 0.55 + density * 0.35;
  return `rgba(${r},${g},${b},${a})`;
}

// ═══════════════════════════════════════════════════════════════════════════
//  DRAWING — CITY MAP
// ═══════════════════════════════════════════════════════════════════════════
function drawCity() {
  if (!G.city) return;
  const { nodes, edges } = G.city;

  // Build node lookup for fast access
  const nodeMap = {};
  for (const n of nodes) nodeMap[n.id] = n;

  // ── Draw edges (roads) ──────────────────────────────────────────────────
  for (const e of edges) {
    const n1 = nodeMap[e.from];
    const n2 = nodeMap[e.to];
    if (!n1 || !n2) continue;

    const p1 = worldToScreen(n1.x, n1.y);
    const p2 = worldToScreen(n2.x, n2.y);

    const isArtery  = e.is_artery;
    const lineWidth = isArtery ? 3.5 * G.scale : 1.8 * G.scale;
    const blocked   = G.incidentEdges.has(`${e.from}-${e.to}`) ||
                      G.incidentEdges.has(`${e.to}-${e.from}`);

    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = blocked
      ? "rgba(249,115,22,0.5)"
      : (isArtery ? COLOR.roadArtery : COLOR.roadMinor);
    ctx.stroke();
  }

  // ── Corridor glow ───────────────────────────────────────────────────────
  for (const [nidStr, sig] of Object.entries(G.signals)) {
    if (!sig.corridor) continue;
    const node = nodeMap[parseInt(nidStr)];
    if (!node) continue;
    const p = worldToScreen(node.x, node.y);
    const r = 18 * G.scale;
    const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
    grad.addColorStop(0,   "rgba(0,255,200,0.35)");
    grad.addColorStop(0.5, "rgba(0,255,200,0.12)");
    grad.addColorStop(1,   "transparent");
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
  }

  // ── Draw nodes (intersections) ──────────────────────────────────────────
  for (const node of nodes) {
    const p   = worldToScreen(node.x, node.y);
    const sig = G.signals[node.id] || { phase: "NS", emergency: false, corridor: false };

    // Node dot — only visible on zoom
    if (G.scale > 0.6) {
      const r = (node.artery_h || node.artery_v) ? 3.5 * G.scale : 2 * G.scale;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = sig.emergency
        ? COLOR.sigEmergency
        : (node.artery_h || node.artery_v ? COLOR.roadArtery : COLOR.nodeIdle);
      ctx.fill();
    }

    // Traffic light signal dot
    if (G.scale > 0.45) {
      const dotR = Math.max(1.5, 3.5 * G.scale);
      const off  = dotR + 2;

      // NS green direction dot
      const nsColor = (sig.phase === "NS")
        ? (sig.emergency ? COLOR.sigEmergency : COLOR.sigGreen)
        : COLOR.sigRed;
      ctx.beginPath();
      ctx.arc(p.x - off, p.y, dotR * 0.7, 0, Math.PI * 2);
      ctx.fillStyle = nsColor;
      ctx.fill();

      // EW green direction dot
      const ewColor = (sig.phase === "EW")
        ? (sig.emergency ? COLOR.sigEmergency : COLOR.sigGreen)
        : COLOR.sigRed;
      ctx.beginPath();
      ctx.arc(p.x + off, p.y, dotR * 0.7, 0, Math.PI * 2);
      ctx.fillStyle = ewColor;
      ctx.fill();
    }

    // District labels — low zoom
    if (G.scale < 0.45 && node.district && node.row % 6 === 2 && node.col % 6 === 2) {
      const p2 = worldToScreen(node.x + 140, node.y + 50);
      ctx.font = `bold ${Math.max(9, 11 * G.scale)}px Inter`;
      ctx.fillStyle = COLOR.districtTxt;
      ctx.textAlign = "center";
      ctx.fillText(node.district.toUpperCase().replace("_", " "), p2.x, p2.y);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  DRAWING — AMBULANCE ROUTES
// ═══════════════════════════════════════════════════════════════════════════
function drawRoutes() {
  if (!G.city) return;
  const nodeMap = {};
  for (const n of G.city.nodes) nodeMap[n.id] = n;

  for (const [ambId, pos] of Object.entries(G.ambPositions)) {
    if (!pos.path || pos.path.length < 2) continue;
    if (pos.status === "arrived") continue;

    // Start rendering from current path_index
    const startIdx = pos.pathIndex || 0;
    if (startIdx >= pos.path.length - 1) continue;

    // Glow
    ctx.save();
    ctx.globalAlpha = 0.15;
    ctx.strokeStyle = COLOR.routeLine;
    ctx.lineWidth   = 8 * G.scale;
    ctx.lineCap     = "round";
    ctx.setLineDash([]);
    ctx.beginPath();
    const p0 = worldToScreen(nodeMap[pos.path[startIdx]]?.x || 0,
                              nodeMap[pos.path[startIdx]]?.y || 0);
    ctx.moveTo(p0.x, p0.y);
    for (let i = startIdx + 1; i < pos.path.length; i++) {
      const nd = nodeMap[pos.path[i]];
      if (!nd) continue;
      const pp = worldToScreen(nd.x, nd.y);
      ctx.lineTo(pp.x, pp.y);
    }
    ctx.stroke();
    ctx.restore();

    // Animated dashed route line
    ctx.save();
    ctx.strokeStyle = COLOR.routeLine;
    ctx.lineWidth   = 2.5 * G.scale;
    ctx.lineCap     = "round";
    ctx.setLineDash([10 * G.scale, 8 * G.scale]);
    ctx.lineDashOffset = -G.routeDash;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    for (let i = startIdx + 1; i < pos.path.length; i++) {
      const nd = nodeMap[pos.path[i]];
      if (!nd) continue;
      const pp = worldToScreen(nd.x, nd.y);
      ctx.lineTo(pp.x, pp.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  DRAWING — AMBULANCES
// ═══════════════════════════════════════════════════════════════════════════
let _pulsePhase = 0;

function drawAmbulances(timestamp) {
  _pulsePhase = (timestamp * 0.003) % (Math.PI * 2);

  for (const [ambId, pos] of Object.entries(G.ambPositions)) {
    const p = worldToScreen(pos.x, pos.y);
    const pulse = 0.5 + 0.5 * Math.sin(_pulsePhase);
    const baseR = 9 * G.scale;

    if (pos.status === "arrived") continue;

    // Outer pulsing ring
    const ringR = baseR * (1.6 + pulse * 0.8);
    ctx.beginPath();
    ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(239,68,68,${0.12 + pulse * 0.12})`;
    ctx.fill();

    // Middle ring
    ctx.beginPath();
    ctx.arc(p.x, p.y, baseR * 1.4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(239,68,68,0.25)";
    ctx.fill();

    // Main circle
    ctx.beginPath();
    ctx.arc(p.x, p.y, baseR, 0, Math.PI * 2);
    ctx.fillStyle = COLOR.ambulance;
    ctx.shadowColor = COLOR.ambulance;
    ctx.shadowBlur  = 10 * G.scale;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Cross symbol
    if (G.scale > 0.4) {
      const cw = baseR * 0.35, ch = baseR * 0.12;
      ctx.fillStyle = "#fff";
      ctx.fillRect(p.x - cw, p.y - ch, cw * 2, ch * 2);
      ctx.fillRect(p.x - ch, p.y - cw, ch * 2, cw * 2);
    }

    // Severity badge
    if (G.scale > 0.5) {
      const bx = p.x + baseR + 2, by = p.y - baseR;
      const sev = pos.severity || 7;
      ctx.fillStyle = sev >= 8 ? "#ef4444" : sev >= 5 ? "#f97316" : "#facc15";
      ctx.beginPath();
      ctx.roundRect(bx - 1, by - 9, 16, 11, 3);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = `bold ${Math.max(6, 8 * G.scale)}px Inter`;
      ctx.textAlign = "left";
      ctx.fillText(`S${sev}`, bx + 1, by);
    }

    // Ambulance ID label
    if (G.scale > 0.7) {
      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.font      = `${Math.max(7, 9 * G.scale)}px Roboto Mono`;
      ctx.textAlign = "center";
      ctx.fillText(ambId, p.x, p.y + baseR + 12 * G.scale);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  DRAWING — INCIDENT MARKERS
// ═══════════════════════════════════════════════════════════════════════════
function drawIncidents() {
  if (!G.city || !G.incidents.length) return;
  const nodeMap = {};
  for (const n of G.city.nodes) nodeMap[n.id] = n;

  for (const inc of G.incidents) {
    const n1 = nodeMap[inc.from];
    const n2 = nodeMap[inc.to];
    if (!n1 || !n2) continue;
    const mx = (n1.x + n2.x) / 2;
    const my = (n1.y + n2.y) / 2;
    const p  = worldToScreen(mx, my);

    ctx.font      = `${Math.max(10, 14 * G.scale)}px serif`;
    ctx.textAlign = "center";
    ctx.fillText("⚠️", p.x, p.y + 5 * G.scale);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  MAIN RENDER LOOP
// ═══════════════════════════════════════════════════════════════════════════
let _rafId = null;

function drawFrame(timestamp = 0) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Background
  ctx.fillStyle = COLOR.bgMap;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle grid at low zoom for reference
  if (G.scale < 0.35) {
    ctx.strokeStyle = "rgba(255,255,255,0.02)";
    ctx.lineWidth   = 0.5;
  }

  drawCity();
  drawRoutes();
  drawIncidents();
  drawAmbulances(timestamp);

  // Animate route dash
  G.routeDash = (G.routeDash + 0.6) % 36;

  // Smooth ambulance interpolation
  for (const pos of Object.values(G.ambPositions)) {
    pos.x += (pos.tx - pos.x) * 0.12;
    pos.y += (pos.ty - pos.y) * 0.12;
  }

  _rafId = requestAnimationFrame(drawFrame);
}

// Start render loop
requestAnimationFrame(drawFrame);

// ═══════════════════════════════════════════════════════════════════════════
//  SOCKET.IO CLIENT
// ═══════════════════════════════════════════════════════════════════════════
function initSocket() {
  G.socket = io({
    transports: ["websocket", "polling"],
  });

  G.socket.on("connect", () => {
    document.getElementById("statusDot").classList.add("connected");
    document.getElementById("statusDot").classList.remove("error");
    document.getElementById("statusText").textContent = "Connected — Live";
  });

  G.socket.on("disconnect", () => {
    document.getElementById("statusDot").classList.remove("connected");
    document.getElementById("statusDot").classList.add("error");
    document.getElementById("statusText").textContent = "Disconnected";
  });

  G.socket.on("city_data", (data) => {
    G.city = data;
    resetView();
    console.log(`City loaded: ${data.nodes.length} nodes, ${data.edges.length} edges`);
  });

  G.socket.on("tick", (state) => {
    G.tick       = state.tick;
    G.signals    = state.signals  || {};
    G.incidents  = state.incidents || [];
    G.metrics    = state.metrics   || {};
    G.ambulances = state.ambulances || [];
    if (state.weather) G.weather = state.weather.condition;

    // Update ambulance interpolation targets
    updateAmbulancePositions(state.ambulances);

    // Update incident edge set
    G.incidentEdges = new Set(state.incidents.map(i => `${i.from}-${i.to}`));

    // Update UI
    updateTopBar(state);
    updateMetrics(state.metrics);
    updateAmbulanceList(state.ambulances);
    updateIncidentList(state.incidents);
    document.getElementById("tickCount").textContent = state.tick;
  });

  G.socket.on("ambulance_dispatched", (amb) => {
    console.log("Dispatched:", amb.id);
  });

  G.socket.on("weather_changed", (wx) => {
    G.weather = wx.condition;
    updateWeatherDisplay(wx);
  });

  G.socket.on("incident_triggered", (inc) => {
    console.log("Incident:", inc);
  });
}

function updateAmbulancePositions(ambulances) {
  const seen = new Set();
  for (const amb of ambulances) {
    seen.add(amb.id);
    if (!G.ambPositions[amb.id]) {
      // New ambulance — snap to position
      G.ambPositions[amb.id] = {
        x: amb.x, y: amb.y, tx: amb.x, ty: amb.y,
        path: amb.path, pathIndex: amb.path_index,
        severity: amb.severity, status: amb.status,
      };
    } else {
      // Update interpolation target
      const pos = G.ambPositions[amb.id];
      pos.tx        = amb.x;
      pos.ty        = amb.y;
      pos.path      = amb.path;
      pos.pathIndex = amb.path_index;
      pos.severity  = amb.severity;
      pos.status    = amb.status;
    }
  }
  // Remove arrived/gone ambulances after a delay
  for (const id of Object.keys(G.ambPositions)) {
    if (!seen.has(id)) delete G.ambPositions[id];
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  UI UPDATES
// ═══════════════════════════════════════════════════════════════════════════
function updateTopBar(state) {
  const active = (state.ambulances || []).filter(a => a.status === "en_route").length;
  document.getElementById("activeAmbs").textContent =
    `${active} ambulance${active !== 1 ? "s" : ""} active`;
  document.getElementById("activeIncidents").textContent =
    `${(state.incidents || []).length} incident${(state.incidents || []).length !== 1 ? "s" : ""}`;

  if (state.weather) {
    document.getElementById("weatherDisplay").textContent =
      `${state.weather.icon} ${state.weather.label}`;
  }
}

function updateMetrics(m) {
  if (!m) return;
  const rt   = m.avg_response_time_s;
  const tp   = m.avg_throughput_vph;
  const wait = m.avg_wait_time_s;
  const co2  = m.avg_co2_g_tick;

  document.getElementById("mResponseTime").textContent =
    rt   ? `${rt.toFixed(1)}s`        : "—";
  document.getElementById("mThroughput").textContent  =
    tp   ? tp.toFixed(1)              : "—";
  document.getElementById("mWaitTime").textContent    =
    wait ? `${wait.toFixed(2)}s`      : "—";
  document.getElementById("mCO2").textContent         =
    co2  ? `${co2.toFixed(0)} g`      : "—";

  // Charts
  if (m.response_history?.length > 1)   updateChart(G.responseChart,  m.response_history);
  if (m.throughput_history?.length > 1) updateChart(G.throughputChart, m.throughput_history);
}

function updateAmbulanceList(ambulances) {
  const el = document.getElementById("ambulanceList");
  el.innerHTML = "";
  for (const amb of ambulances) {
    const div = document.createElement("div");
    div.className = `amb-item${amb.status === "arrived" ? " arrived" : ""}`;
    const sevColor = amb.severity >= 8 ? "#ef4444" : amb.severity >= 5 ? "#f97316" : "#facc15";
    div.innerHTML = `
      <span class="amb-sev" style="background:${sevColor}">S${amb.severity}</span>
      <span class="amb-id">${amb.id}</span>
      <span class="amb-stat">${amb.status === "en_route" ? "🚑 En Route" :
                               amb.status === "arrived"  ? "✅ Arrived"  : "⏳ Waiting"}</span>
    `;
    // Click to center on ambulance
    div.style.cursor = "pointer";
    div.addEventListener("click", () => centerOnAmbulance(amb));
    el.appendChild(div);
  }
}

function centerOnAmbulance(amb) {
  G.scale = 1.2;
  G.tx = canvas.width  / 2 - amb.x * G.scale;
  G.ty = canvas.height / 2 - amb.y * G.scale;
}

function updateIncidentList(incidents) {
  const el = document.getElementById("incidentList");
  el.innerHTML = "";
  for (const inc of incidents) {
    const div = document.createElement("div");
    div.className = "inc-item new";
    const typeEmoji = inc.type === "manual" ? "🚧" :
                      inc.type === "speed_drop" ? "🚗" : "📷";
    div.textContent = `${typeEmoji} Edge ${inc.from}→${inc.to} (${inc.type})`;
    el.appendChild(div);
  }
}

function updateWeatherDisplay(wx) {
  document.getElementById("weatherDisplay").textContent = `${wx.icon} ${wx.label}`;
  document.querySelectorAll(".wx-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.wx === wx.condition);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
//  CHARTS (Chart.js)
// ═══════════════════════════════════════════════════════════════════════════
function makeSparkline(canvasId, label, color) {
  const el = document.getElementById(canvasId);
  if (!el) return null;
  return new Chart(el.getContext("2d"), {
    type: "line",
    data: {
      labels: [],
      datasets: [{
        label,
        data: [],
        borderColor: color,
        borderWidth: 1.5,
        pointRadius: 0,
        tension: 0.4,
        fill: true,
        backgroundColor: color.replace(")", ", 0.10)").replace("rgb", "rgba"),
      }]
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { display: false },
        y: { display: false, beginAtZero: true },
      },
    }
  });
}

function updateChart(chart, data) {
  if (!chart) return;
  chart.data.labels   = data.map((_, i) => i);
  chart.data.datasets[0].data = data;
  chart.update("none");
}

// ═══════════════════════════════════════════════════════════════════════════
//  CONTROLS
// ═══════════════════════════════════════════════════════════════════════════
function dispatchAmbulance() {
  const sev = parseInt(document.getElementById("sevSlider").value);
  if (G.socket) G.socket.emit("dispatch_ambulance", { severity: sev });
}

function setWeather(condition) {
  if (G.socket) G.socket.emit("set_weather", { condition });
  document.querySelectorAll(".wx-btn").forEach(b =>
    b.classList.toggle("active", b.dataset.wx === condition));
}

function triggerIncident() {
  if (G.socket) G.socket.emit("trigger_incident", {});
}

// Speed slider
document.getElementById("speedSlider").addEventListener("input", function () {
  const v = parseFloat(this.value);
  document.getElementById("speedVal").textContent = `${v}×`;
  if (G.socket) G.socket.emit("set_speed", { factor: v });
});

// Severity slider
document.getElementById("sevSlider").addEventListener("input", function () {
  const v = parseInt(this.value);
  document.getElementById("sevVal").textContent = v;
  const el = document.getElementById("sevVal");
  el.style.background = v >= 8 ? "#ef4444" : v >= 5 ? "#f97316" : "#facc15";
});

// ═══════════════════════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════════════════════
window.addEventListener("DOMContentLoaded", () => {
  // Charts
  G.responseChart  = makeSparkline("responseChart",  "Response Time (s)", "rgb(59,130,246)");
  G.throughputChart= makeSparkline("throughputChart", "Throughput",        "rgb(34,197,94)");

  // Connect WebSocket
  initSocket();

  // Fit initial view
  resetView();
});
