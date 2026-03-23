/**
 * controller.js — SmartTraffic Central Controller
 * Leaflet-based: shows ALL ambulances on real Hyderabad map.
 * Dispatches ambulances via click-on-map + OSRM routing.
 * Receives live tick state from Flask-SocketIO.
 */
"use strict";

// ═══════════════════════════════════════════════════════
//  CONFIG
// ═══════════════════════════════════════════════════════
const CITY_CENTER  = [17.3850, 78.4867];
const OSRM_URL     = "https://router.project-osrm.org/route/v1/driving/";
const COLORS       = ["#ef4444","#f97316","#3b82f6","#22c55e","#a855f7",
                       "#06b6d4","#eab308","#ec4899","#14b8a6","#8b5cf6"];
const HOSPITALS = [
  { name:"Apollo Hospital, Jubilee Hills",           lat:17.4219, lng:78.3583 },
  { name:"KIMS Hospitals, Secunderabad",             lat:17.4298, lng:78.4378 },
  { name:"Yashoda Hospital, Secunderabad",           lat:17.4608, lng:78.5000 },
  { name:"NIMS, Punjagutta",                         lat:17.4022, lng:78.4647 },
  { name:"CARE Hospitals, Banjara Hills",            lat:17.4194, lng:78.4481 },
  { name:"LV Prasad Eye Institute, Banjara Hills",   lat:17.4285, lng:78.4354 },
  { name:"Sunshine Hospital, PG Road",               lat:17.4302, lng:78.4738 },
  { name:"Medicover Hospital, Hi-Tech City",         lat:17.4448, lng:78.3741 },
];

// ═══════════════════════════════════════════════════════
//  GLOBAL STATE
// ═══════════════════════════════════════════════════════
const G = {
  map:             null,
  socket:          null,
  cityData:        null,
  nodeMap:         {},
  signalMarkers:   {},   // node_id -> L.circleMarker
  ambMarkers:      {},   // amb_id  -> {marker, routeLine}
  ambColors:       {},   // amb_id  -> color
  colorIdx:        0,
  incidentMarkers: [],
  hospitalMarkers: [],
  chartRT:         null,
  chartTP:         null,
  // Dispatch state
  dispatchMode:    false,
  pickStep:        0,    // 0=origin, 1=dest
  pickOrigin:      null,
  pickDest:        null,
  pickSeverity:    8,
  pickMarkerO:     null,
  pickMarkerD:     null,
};

// ═══════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════
window.addEventListener("DOMContentLoaded", () => {
  initMap();
  initSocket();
  initCharts();
  initSliders();
});

function initMap() {
  G.map = L.map("map", {
    center: CITY_CENTER, zoom: 12,
    zoomControl: true,
    attributionControl: false,
  });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
  }).addTo(G.map);
  L.control.attribution({ position:"bottomright", prefix:"© OSM" }).addTo(G.map);

  // Map click → dispatch flow
  G.map.on("click", onMapClick);
  G.map.on("dblclick", (e) => e.originalEvent.stopPropagation());

  // Place hospital markers
  HOSPITALS.forEach(h => {
    const ico = L.divIcon({
      html:`<div style="background:#22c55e;width:28px;height:28px;border-radius:50%;
                        border:2px solid #fff;display:flex;align-items:center;
                        justify-content:center;font-size:14px;
                        box-shadow:0 0 10px rgba(34,197,94,.5)">🏥</div>`,
      className:"", iconSize:[28,28], iconAnchor:[14,14],
    });
    L.marker([h.lat, h.lng], { icon: ico, zIndexOffset:200 })
     .bindPopup(`<b>${h.name}</b>`)
     .addTo(G.map);
  });
}

function resetView() {
  G.map.setView(CITY_CENTER, 12);
}

// ═══════════════════════════════════════════════════════
//  SIGNAL MARKERS (from city data)
// ═══════════════════════════════════════════════════════
function initSignalLayer(cityData) {
  G.cityData = cityData;
  G.nodeMap  = {};
  for (const n of cityData.nodes) G.nodeMap[n.id] = n;

  // Show signal dots only at arterial intersections by default
  for (const node of cityData.nodes) {
    if (!node.artery_h && !node.artery_v) continue;
    const cm = L.circleMarker([node.lat, node.lng], {
      radius:      3,
      fillColor:   "#22c55e",
      color:       "#fff",
      weight:      0.5,
      fillOpacity: 0.85,
      pane:        "markerPane",
    }).addTo(G.map);
    cm.bindTooltip(`${node.district} — ${node.signal_phase || "NS"}`,
                   { direction:"top", opacity:0.85 });
    G.signalMarkers[node.id] = cm;
  }

  // On high zoom, show all signals
  G.map.on("zoomend", () => {
    const z = G.map.getZoom();
    for (const node of cityData.nodes) {
      if (node.artery_h || node.artery_v) continue;
      if (!G.signalMarkers[node.id]) {
        if (z >= 16) {
          const cm = L.circleMarker([node.lat, node.lng], {
            radius:2, fillColor:"#22c55e", color:"#fff", weight:0.5, fillOpacity:.75
          }).addTo(G.map);
          G.signalMarkers[node.id] = cm;
        }
      } else if (z < 16) {
        G.map.removeLayer(G.signalMarkers[node.id]);
        delete G.signalMarkers[node.id];
      }
    }
  });
}

function updateSignals(signals) {
  for (const [nidStr, sig] of Object.entries(signals)) {
    const cm = G.signalMarkers[parseInt(nidStr)];
    if (!cm) continue;
    let color = sig.phase === "NS" ? "#22c55e" : "#94a3b8";
    if (sig.corridor)  color = "#06b6d4";
    if (sig.emergency) color = "#00ffcc";
    cm.setStyle({ fillColor: color, radius: sig.emergency ? 5 : 3 });
  }
}

// ═══════════════════════════════════════════════════════
//  AMBULANCE MARKERS
// ═══════════════════════════════════════════════════════
function getColor(ambId) {
  if (!G.ambColors[ambId]) {
    G.ambColors[ambId] = COLORS[G.colorIdx % COLORS.length];
    G.colorIdx++;
  }
  return G.ambColors[ambId];
}

function makeAmbIcon(color, headingDeg, isDriver = false) {
  const glow = isDriver ? "var(--purple)" : color;
  return L.divIcon({
    html:`<svg width="44" height="44" viewBox="0 0 44 44" xmlns="http://www.w3.org/2000/svg"
              style="transform:rotate(${headingDeg}deg);transform-origin:center;transition:transform .15s linear">
      <circle cx="22" cy="22" r="19" fill="${color}" stroke="white" stroke-width="2.5"/>
      <rect x="10" y="19" width="24" height="6" rx="2" fill="white"/>
      <rect x="19" y="10" width="6" height="24" rx="2" fill="white"/>
      <circle cx="22" cy="7" r="4" fill="#3b82f6">
        <animate attributeName="fill" values="#3b82f6;${color};#3b82f6" dur="0.55s" repeatCount="indefinite"/>
      </circle>
      ${isDriver ? '<circle cx="36" cy="8" r="5" fill="#a855f7" stroke="white" stroke-width="1.5"/>' : ""}
    </svg>`,
    className:"", iconSize:[44,44], iconAnchor:[22,22],
  });
}

function updateAmbulances(ambulances) {
  const seen = new Set();
  for (const amb of ambulances) {
    if (!amb.lat || !amb.lng) continue;
    seen.add(amb.id);
    const color   = getColor(amb.id);
    const isDriver = (amb.source === "driver" || (amb.id || "").includes("driver"));
    const headDeg  = (amb.heading * 180 / Math.PI - 90 + 360) % 360;

    if (!G.ambMarkers[amb.id]) {
      // New ambulance
      const marker = L.marker([amb.lat, amb.lng], {
        icon:          makeAmbIcon(color, headDeg, isDriver),
        zIndexOffset:  1000,
      }).addTo(G.map)
        .bindPopup(() => makeAmbPopup(amb));
      G.ambMarkers[amb.id] = { marker, routeLine: null };
    } else {
      // Update position + icon
      const entry = G.ambMarkers[amb.id];
      entry.marker.setLatLng([amb.lat, amb.lng]);
      entry.marker.setIcon(makeAmbIcon(color, headDeg, isDriver));
    }

    // Draw route line
    drawRoute(amb, color);

    // Remove if arrived after delay
    if (amb.status === "arrived") {
      setTimeout(() => removeAmbulance(amb.id), 8000);
    }
  }

  // Remove markers for ambulances no longer in state
  for (const id of Object.keys(G.ambMarkers)) {
    if (!seen.has(id)) removeAmbulance(id);
  }
}

function drawRoute(amb, color) {
  const entry = G.ambMarkers[amb.id];
  if (!entry) return;

  let coords = [];

  if (amb.route_coords && amb.route_coords.length > 1) {
    // Real ambulance: OSRM route (from path_index onward)
    coords = amb.route_coords.slice(amb.path_index || 0).map(c => [c[0], c[1]]);
  } else if (amb.path && amb.path.length > 1 && G.nodeMap) {
    // Grid ambulance: lat/lng from node map (remaining path)
    const startIdx = amb.path_index || 0;
    coords = amb.path.slice(startIdx)
      .map(nid => {
        const n = G.nodeMap[nid];
        return n ? [n.lat, n.lng] : null;
      })
      .filter(Boolean);
  }

  if (coords.length < 2) return;

  if (entry.routeLine) {
    entry.routeLine.setLatLngs(coords);
  } else {
    // Glow layer
    L.polyline(coords, { color, weight:14, opacity:0.12 }).addTo(G.map);
    // Main line with animated dash
    entry.routeLine = L.polyline(coords, {
      color, weight: 5, opacity: 0.85,
      dashArray: "12 7", dashOffset: "0",
    }).addTo(G.map);
  }
}

function removeAmbulance(id) {
  const entry = G.ambMarkers[id];
  if (!entry) return;
  G.map.removeLayer(entry.marker);
  if (entry.routeLine) G.map.removeLayer(entry.routeLine);
  delete G.ambMarkers[id];
  delete G.ambColors[id];
}

function makeAmbPopup(amb) {
  const src = amb.source === "driver" ? "🚑 Driver View" : "🏙️ Controller";
  const sev = amb.severity;
  const origName = amb.origin_name || "–";
  const destName = amb.dest_name   || "–";
  return `<b style="color:${getColor(amb.id)}">${amb.id}</b><br/>
          Severity: <b>${sev}/10</b><br/>
          Source: ${src}<br/>
          From: ${origName}<br/>
          To: ${destName}<br/>
          Status: <b>${amb.status}</b>`;
}

// ═══════════════════════════════════════════════════════
//  INCIDENTS
// ═══════════════════════════════════════════════════════
function updateIncidents(incidents) {
  // Clear old
  G.incidentMarkers.forEach(m => G.map.removeLayer(m));
  G.incidentMarkers = [];

  for (const inc of incidents) {
    // Try to get lat/lng from node map
    const n1 = G.nodeMap[inc.from];
    const n2 = G.nodeMap[inc.to];
    if (!n1 || !n2) continue;
    const lat = (n1.lat + n2.lat) / 2;
    const lng = (n1.lng + n2.lng) / 2;
    const ico = L.divIcon({
      html:`<div style="font-size:22px;text-shadow:0 0 10px rgba(249,115,22,.7);">⚠️</div>`,
      className:"", iconSize:[28,28], iconAnchor:[14,14],
    });
    const m = L.marker([lat, lng], { icon: ico, zIndexOffset: 500 })
               .bindPopup(`🚧 Incident: ${inc.type}`)
               .addTo(G.map);
    G.incidentMarkers.push(m);
  }
}

// ═══════════════════════════════════════════════════════
//  UI UPDATES
// ═══════════════════════════════════════════════════════
function updateTopbar(state) {
  const active = (state.ambulances || []).filter(a => a.status === "en_route").length;
  document.getElementById("activeAmbsInfo").textContent =
    `${active} ambulance${active !== 1 ? "s" : ""} active`;
  document.getElementById("activeIncInfo").textContent =
    `${(state.incidents || []).length} incident${(state.incidents || []).length !== 1 ? "s" : ""}`;
  if (state.weather) {
    document.getElementById("wxDisplay").textContent =
      `${state.weather.icon} ${state.weather.label}`;
    document.querySelectorAll(".wx").forEach(b =>
      b.classList.toggle("active", b.dataset.wx === state.weather.condition));
  }
}

function updateAmbList(ambulances) {
  const el = document.getElementById("ambList");
  el.innerHTML = "";
  for (const amb of ambulances) {
    const color = getColor(amb.id);
    const div   = document.createElement("div");
    div.className = "amb-item";
    div.style.borderLeftColor = color;
    const isDriver = amb.source === "driver";
    div.innerHTML = `
      <span class="amb-badge" style="background:${color}">S${amb.severity}</span>
      <span class="amb-id">${amb.id}${isDriver ? " 🚑" : ""}</span>
      <span class="amb-status">${amb.status === "en_route" ? "🚔 Moving" :
                                  amb.status === "arrived"  ? "✅ Done"   : "⏳ Wait"}</span>`;
    div.onclick = () => {
      if (G.ambMarkers[amb.id]) G.map.panTo(G.ambMarkers[amb.id].marker.getLatLng());
    };
    el.appendChild(div);
  }
}

function updateMetrics(m) {
  if (!m) return;
  document.getElementById("mRT").textContent = m.avg_response_time_s ? `${m.avg_response_time_s.toFixed(1)}s` : "—";
  document.getElementById("mTP").textContent = m.avg_throughput_vph  ? m.avg_throughput_vph.toFixed(1)  : "—";
  document.getElementById("mWT").textContent = m.avg_wait_time_s     ? `${m.avg_wait_time_s.toFixed(2)}s` : "—";
  document.getElementById("mCO").textContent = m.avg_co2_g_tick      ? `${m.avg_co2_g_tick.toFixed(0)}g`  : "—";
  if (m.response_history?.length  > 1) updateChart(G.chartRT, m.response_history);
  if (m.throughput_history?.length > 1) updateChart(G.chartTP, m.throughput_history);
}

function updateIncList(incidents) {
  const el = document.getElementById("incList");
  el.innerHTML = "";
  incidents.forEach(i => {
    const d = document.createElement("div");
    d.className = "inc-item";
    d.textContent = `⚠️ Edge ${i.from}→${i.to} (${i.type})`;
    el.appendChild(d);
  });
}

// ═══════════════════════════════════════════════════════
//  DISPATCH — click-on-real-map flow
// ═══════════════════════════════════════════════════════
function startDispatchMode() {
  G.dispatchMode = true;
  G.pickStep     = 0;
  G.pickOrigin   = null;
  G.pickDest     = null;
  G.pickSeverity = parseInt(document.getElementById("sevSlider").value);
  document.getElementById("pickHint").style.display = "block";
  document.getElementById("pickStep").textContent = "📍 Click map to set accident location…";
  document.getElementById("map").classList.add("dispatch-mode");
}

async function onMapClick(e) {
  if (!G.dispatchMode) return;
  const { lat, lng } = e.latlng;

  if (G.pickStep === 0) {
    // Set origin
    G.pickOrigin = { lat, lng };
    if (G.pickMarkerO) G.map.removeLayer(G.pickMarkerO);
    G.pickMarkerO = L.circleMarker([lat, lng], {
      radius:10, fillColor:"#ef4444", color:"#fff", weight:2, fillOpacity:1
    }).bindPopup("Accident Location").addTo(G.map).openPopup();

    // Auto-find nearest hospital as destination
    const nearest = nearestHospital(lat, lng);
    G.pickDest    = nearest;
    document.getElementById("pickStep").textContent =
      `🏥 Routing to ${nearest.name}…`;
    G.pickStep = 1;

    if (G.pickMarkerD) G.map.removeLayer(G.pickMarkerD);
    G.pickMarkerD = L.circleMarker([nearest.lat, nearest.lng], {
      radius:10, fillColor:"#22c55e", color:"#fff", weight:2, fillOpacity:1
    }).bindPopup(`Hospital: ${nearest.name}`).addTo(G.map);

    // Fetch OSRM route and dispatch
    await dispatchToServer(G.pickOrigin, G.pickDest);
    cancelDispatchMode();

  }
}

function cancelDispatchMode() {
  G.dispatchMode = false;
  document.getElementById("pickHint").style.display = "none";
  document.getElementById("map").classList.remove("dispatch-mode");
}

function nearestHospital(lat, lng) {
  return HOSPITALS.reduce((best, h) => {
    const d = Math.hypot(lat - h.lat, lng - h.lng);
    return (!best || d < best._d) ? { ...h, _d: d } : best;
  }, null);
}

async function dispatchToServer(origin, dest) {
  try {
    const url = `${OSRM_URL}${origin.lng},${origin.lat};${dest.lng},${dest.lat}`
              + `?overview=full&geometries=geojson`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
    const json = await resp.json();
    if (json.code !== "Ok" || !json.routes?.length) throw new Error("No route");

    const routeCoords = json.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
    G.socket.emit("dispatch_real", {
      route_coords: routeCoords,
      origin_name:  "Accident Site",
      dest_name:    dest.name || "Hospital",
      severity:     G.pickSeverity,
      source:       "controller",
    });
  } catch (err) {
    console.error("Dispatch OSRM error:", err);
    // Fallback: straight line
    G.socket.emit("dispatch_real", {
      route_coords: [[origin.lat, origin.lng], [dest.lat, dest.lng]],
      origin_name:  "Accident Site",
      dest_name:    dest.name || "Hospital",
      severity:     G.pickSeverity,
      source:       "controller",
    });
  }
}

// ═══════════════════════════════════════════════════════
//  SOCKET.IO
// ═══════════════════════════════════════════════════════
function initSocket() {
  G.socket = io({ transports: ["websocket", "polling"] });

  G.socket.on("connect", () => {
    document.getElementById("statusDot").classList.add("on");
    document.getElementById("statusText").textContent = "Connected — Live";
  });
  G.socket.on("disconnect", () => {
    document.getElementById("statusDot").classList.remove("on");
    document.getElementById("statusText").textContent = "Disconnected";
  });
  G.socket.on("city_data", (data) => {
    initSignalLayer(data);
  });
  G.socket.on("tick", (state) => {
    document.getElementById("tickBadge").textContent = `T:${state.tick}`;
    updateSignals(state.signals  || {});
    updateAmbulances(state.ambulances || []);
    updateTopbar(state);
    updateAmbList(state.ambulances || []);
    updateMetrics(state.metrics || {});
    updateIncidents(state.incidents || []);
    updateIncList(state.incidents || []);
  });
  G.socket.on("weather_changed", (wx) => {
    document.getElementById("wxDisplay").textContent = `${wx.icon} ${wx.label}`;
    document.querySelectorAll(".wx").forEach(b =>
      b.classList.toggle("active", b.dataset.wx === wx.condition));
  });
}

// ═══════════════════════════════════════════════════════
//  CONTROLS
// ═══════════════════════════════════════════════════════
function setWeather(c)     { G.socket?.emit("set_weather",    { condition: c }); }
function triggerIncident() { G.socket?.emit("trigger_incident", {}); }

// ═══════════════════════════════════════════════════════
//  CHARTS
// ═══════════════════════════════════════════════════════
function initCharts() {
  G.chartRT = mkChart("chartRT", "Response Time", "#3b82f6");
  G.chartTP = mkChart("chartTP", "Throughput",    "#22c55e");
}
function mkChart(id, label, color) {
  const el = document.getElementById(id);
  if (!el) return null;
  return new Chart(el.getContext("2d"), {
    type:"line",
    data:{ labels:[], datasets:[{ label, data:[], borderColor:color, borderWidth:1.5,
      pointRadius:0, tension:0.4, fill:true,
      backgroundColor:color.replace("rgb","rgba").replace(")",",0.10)") }] },
    options:{ animation:false, responsive:true, maintainAspectRatio:false,
      plugins:{legend:{display:false}}, scales:{x:{display:false},y:{display:false,beginAtZero:true}} },
  });
}
function updateChart(c, data) {
  if (!c) return;
  c.data.labels = data.map((_,i)=>i);
  c.data.datasets[0].data = data;
  c.update("none");
}

// ═══════════════════════════════════════════════════════
//  SLIDERS
// ═══════════════════════════════════════════════════════
function initSliders() {
  document.getElementById("sevSlider").addEventListener("input", function() {
    const v = parseInt(this.value);
    document.getElementById("sevVal").textContent = v;
    G.pickSeverity = v;
  });
  document.getElementById("speedSlider").addEventListener("input", function() {
    document.getElementById("speedVal").textContent = `${this.value}×`;
    G.socket?.emit("set_speed", { factor: parseFloat(this.value) });
  });
}
