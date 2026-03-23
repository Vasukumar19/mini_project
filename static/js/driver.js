/**
 * driver.js — Ambulance Driver Navigation Engine
 * Real Leaflet map, OSRM routing, smooth animation, server sync.
 */
"use strict";

const PRESETS = [
  { label:"LV Prasad → Yashoda",
    origin:{ lat:17.4285, lng:78.4354, name:"LV Prasad Eye Institute, Banjara Hills" },
    dest:  { lat:17.4608, lng:78.5000, name:"Yashoda Hospital, Secunderabad" } },
  { label:"KIMS → Apollo",
    origin:{ lat:17.4298, lng:78.4378, name:"KIMS Hospitals, Secunderabad" },
    dest:  { lat:17.4219, lng:78.3583, name:"Apollo Hospitals, Jubilee Hills" } },
  { label:"Charminar → NIMS",
    origin:{ lat:17.3616, lng:78.4747, name:"Charminar Area" },
    dest:  { lat:17.4022, lng:78.4647, name:"NIMS, Punjagutta" } },
  { label:"HiTech City → CARE",
    origin:{ lat:17.4474, lng:78.3762, name:"HiTech City, Madhapur" },
    dest:  { lat:17.4194, lng:78.4481, name:"CARE Hospitals, Banjara Hills" } },
];

const G = {
  map:             null,
  ambMarker:       null,
  originMarker:    null,
  destMarker:      null,
  routeLayer:      null,
  routeCoords:     [],
  steps:           [],
  currentCoordIdx: 0,
  segProgress:     0.0,
  isRunning:       false,
  lastTs:          null,
  simSpeed:        8,
  totalDistM:      0,
  elapsedDistM:    0,
  socketIO:        null,
  pickMode:        null,
  pickOrigin:      null,
  pickDest:        null,
  heading:         0,
  currentStepIdx:  0,
  myAmbId:         null,   // assigned by server after driver_online
  _posTimer:       null,   // interval for live position broadcasts
};

const AMBULANCE_SPEED_KMH = 80;
const OSRM_URL = "https://router.project-osrm.org/route/v1/driving/";

// ── MANEUVER ARROWS ─────────────────────────────────────────────────
const ARROWS = {
  "turn-left":"↰","turn-right":"↱","turn-slight left":"↖","turn-slight right":"↗",
  "turn-sharp left":"↙","turn-sharp right":"↘","continue":"↑","depart":"▶",
  "arrive":"⭐","roundabout":"↺","merge":"⤴","fork":"⤵",
};
function getArrow(step) {
  const t = step.maneuver?.type || "continue", m = step.maneuver?.modifier || "";
  return ARROWS[`${t}-${m}`] || ARROWS[t] || "↑";
}

// ════════════════════════════════════════════════════════════
//  INIT
// ════════════════════════════════════════════════════════════
window.addEventListener("DOMContentLoaded", () => {
  initMap();
  connectSocket();
  document.getElementById("simSpeed").addEventListener("input", function () {
    G.simSpeed = parseFloat(this.value);
    document.getElementById("simSpeedVal").textContent = `${G.simSpeed}×`;
  });
});

function initMap() {
  G.map = L.map("map", { center:[17.3850,78.4867], zoom:14, zoomControl:false, attributionControl:false });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom:19 }).addTo(G.map);
  L.control.attribution({ position:"bottomleft", prefix:"" }).addTo(G.map);
  L.control.zoom({ position:"topright" }).addTo(G.map);
  G.map.on("click", onMapClick);
}

// ════════════════════════════════════════════════════════════
//  SOCKET.IO — sync with controller
// ════════════════════════════════════════════════════════════
function connectSocket() {
  try {
    G.socketIO = io({ transports:["websocket","polling"] });
    G.socketIO.on("driver_registered", (d) => {
      G.myAmbId = d.amb_id;
      console.log("Registered with controller as", G.myAmbId);
    });
    G.socketIO.on("tick", (state) => {
      if (state.ambulances?.some(a => a.status === "en_route")) {
        const el = document.getElementById("corridorToast");
        el.classList.add("show");
        clearTimeout(G._toastTimer);
        G._toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
      }
    });
  } catch(e) { console.warn("SocketIO unavailable:", e); }
}

function _registerWithController(origin, dest) {
  if (!G.socketIO || !G.routeCoords.length) return;
  G.socketIO.emit("driver_online", {
    route_coords: G.routeCoords,
    origin_name:  origin.name || "Accident",
    dest_name:    dest.name   || "Hospital",
    severity:     parseInt(document.getElementById("simSpeed")?.value || 8),
  });
}

function _startPositionBroadcast() {
  if (G._posTimer) clearInterval(G._posTimer);
  G._posTimer = setInterval(() => {
    if (!G.socketIO || !G.myAmbId || !G.isRunning) return;
    G.socketIO.emit("driver_position", {
      amb_id:  G.myAmbId,
      lat:     G.ambMarker?.getLatLng().lat || 0,
      lng:     G.ambMarker?.getLatLng().lng || 0,
      heading: G.heading,
      speed:   AMBULANCE_SPEED_KMH,
      status:  "en_route",
    });
  }, 1000);
}

function _stopPositionBroadcast() {
  if (G._posTimer) { clearInterval(G._posTimer); G._posTimer = null; }
}

// ════════════════════════════════════════════════════════════
//  PRESET / MAP PICK
// ════════════════════════════════════════════════════════════
function loadPreset(idx) {
  const p = PRESETS[idx];
  document.getElementById("setupModal").style.display = "none";
  startNavigation(p.origin, p.dest);
}

function startMapPicking() {
  document.getElementById("setupModal").style.display = "none";
  G.pickMode = "origin"; G.pickOrigin = null; G.pickDest = null;
  G.map.getContainer().classList.add("picking-cursor");
  showToast("📍 Click map to set ACCIDENT location");
}

function onMapClick(e) {
  if (!G.pickMode) return;
  const {lat, lng} = e.latlng;
  if (G.pickMode === "origin") {
    G.pickOrigin = { lat, lng, name:"Accident Location" };
    placeMarker("origin", lat, lng, "Accident Location (Origin)");
    G.pickMode = "dest";
    showToast("🏥 Now click to set HOSPITAL destination");
  } else {
    G.pickDest = { lat, lng, name:"Hospital" };
    placeMarker("dest", lat, lng, "Hospital (Destination)");
    G.pickMode = null;
    G.map.getContainer().classList.remove("picking-cursor");
    startNavigation(G.pickOrigin, G.pickDest);
  }
}

// ════════════════════════════════════════════════════════════
//  NAVIGATION
// ════════════════════════════════════════════════════════════
async function startNavigation(origin, dest) {
  document.getElementById("turnStreet").textContent = "Calculating route…";
  document.getElementById("turnArrowBox").textContent = "⏳";
  placeMarker("origin", origin.lat, origin.lng, origin.name);
  placeMarker("dest",   dest.lat,   dest.lng,   dest.name);
  G.map.fitBounds([[origin.lat,origin.lng],[dest.lat,dest.lng]], {padding:[80,80]});

  try {
    const url = `${OSRM_URL}${origin.lng},${origin.lat};${dest.lng},${dest.lat}`
              + `?overview=full&geometries=geojson&steps=true`;
    const resp = await fetch(url, {signal:AbortSignal.timeout(10000)});
    const json = await resp.json();
    if (json.code !== "Ok" || !json.routes?.length) throw new Error("No route");
    applyRoute(json.routes[0], origin, dest);
  } catch(err) {
    console.warn("OSRM fallback:", err);
    applyRoute({
      geometry:{coordinates:[[origin.lng,origin.lat],[dest.lng,dest.lat]]},
      distance: haversineM(origin.lat,origin.lng,dest.lat,dest.lng),
      duration: haversineM(origin.lat,origin.lng,dest.lat,dest.lng) / 22,
      legs:[{steps:[]}],
    }, origin, dest);
  }
  beginSimulation();
}

function applyRoute(route, origin, dest) {
  G.routeCoords    = route.geometry.coordinates.map(c => [c[1],c[0]]);
  G.steps          = route.legs?.[0]?.steps || [];
  G.totalDistM     = route.distance;
  G.elapsedDistM   = 0;
  G.currentCoordIdx = 0;
  G.segProgress    = 0;
  G.currentStepIdx = 0;

  if (G.routeLayer) G.map.removeLayer(G.routeLayer);
  L.polyline(G.routeCoords, {color:"rgba(59,130,246,0.18)",weight:18,lineCap:"round"}).addTo(G.map);
  G.routeLayer = L.polyline(G.routeCoords, {color:"#3b82f6",weight:6,lineCap:"round",lineJoin:"round"}).addTo(G.map);

  if (!G.ambMarker) {
    G.ambMarker = L.marker(G.routeCoords[0], {icon:makeAmbIcon(0), zIndexOffset:1000}).addTo(G.map);
  } else {
    G.ambMarker.setLatLng(G.routeCoords[0]);
    G.ambMarker.setIcon(makeAmbIcon(0));
  }

  _registerWithController(origin, dest);
  buildStepChips();
  updateBottomBar(G.totalDistM, G.totalDistM / 22, 0);
}

// ════════════════════════════════════════════════════════════
//  AMBULANCE ICON
// ════════════════════════════════════════════════════════════
function makeAmbIcon(headingDeg) {
  return L.divIcon({
    html:`<svg width="52" height="52" viewBox="0 0 52 52" xmlns="http://www.w3.org/2000/svg"
              style="transform:rotate(${headingDeg}deg);transform-origin:center;transition:transform .15s linear">
      <circle cx="26" cy="26" r="24" stroke="rgba(239,68,68,0.3)" stroke-width="3" fill="none">
        <animate attributeName="r" values="20;28;20" dur="1.4s" repeatCount="indefinite"/>
        <animate attributeName="opacity" values="0.8;0;0.8" dur="1.4s" repeatCount="indefinite"/>
      </circle>
      <circle cx="26" cy="26" r="18" fill="#ef4444" stroke="white" stroke-width="2.5"/>
      <rect x="14" y="23" width="24" height="6" rx="1.5" fill="white"/>
      <rect x="23" y="14" width="6" height="24" rx="1.5" fill="white"/>
      <circle cx="26" cy="10" r="4" fill="#3b82f6">
        <animate attributeName="fill" values="#3b82f6;#ef4444;#3b82f6" dur="0.6s" repeatCount="indefinite"/>
      </circle>
    </svg>`,
    className:"", iconSize:[52,52], iconAnchor:[26,26],
  });
}

// ════════════════════════════════════════════════════════════
//  MARKERS
// ════════════════════════════════════════════════════════════
function placeMarker(type, lat, lng, label) {
  const existing = type === "origin" ? G.originMarker : G.destMarker;
  if (existing) G.map.removeLayer(existing);
  const html = type === "origin"
    ? `<div class="origin-marker">📍</div>`
    : `<div class="hospital-marker">🏥</div>`;
  const ico = L.divIcon({ html, className:"", iconSize:[36,36], iconAnchor:[18,18] });
  const m = L.marker([lat,lng],{icon:ico,zIndexOffset:500})
              .bindPopup(label).addTo(G.map);
  if (type === "origin") G.originMarker = m;
  else                   G.destMarker   = m;
}

// ════════════════════════════════════════════════════════════
//  TURN CHIPS
// ════════════════════════════════════════════════════════════
function buildStepChips() {
  const p = document.getElementById("stepsPanel");
  p.innerHTML = "";
  G.steps.forEach((s, i) => {
    const dist = s.distance < 1000 ? `${Math.round(s.distance)}m` : `${(s.distance/1000).toFixed(1)}km`;
    const chip = document.createElement("div");
    chip.className = "step-chip" + (i===0?" active":"");
    chip.id = `chip-${i}`;
    chip.innerHTML = `<span>${getArrow(s)}</span><span>${s.name||"Road"} (${dist})</span>`;
    p.appendChild(chip);
  });
}

function updateNavCard(stepIdx) {
  const s = G.steps[stepIdx];
  if (!s) return;
  const arrow = getArrow(s);
  const t = s.maneuver?.type || "";
  const col = t.includes("left")?"#f59e0b":t.includes("right")?"#3b82f6":t==="arrive"?"#22c55e":"#3b82f6";
  document.getElementById("turnArrowBox").textContent = arrow;
  document.getElementById("turnArrowBox").style.background = col;
  document.getElementById("turnArrowBox").style.boxShadow = `0 0 20px ${col}66`;
  document.getElementById("turnStreet").textContent = s.name || "(unnamed road)";
  const next = G.steps[stepIdx+1];
  document.getElementById("turnNext").textContent = next ? `Then ${getArrow(next)} ${next.name||""}` : "";
  const dist = s.distance < 1000 ? `${Math.round(s.distance)} m` : `${(s.distance/1000).toFixed(1)} km`;
  document.getElementById("turnDist").textContent = dist;
  document.querySelectorAll(".step-chip").forEach(c => c.classList.remove("active"));
  const chip = document.getElementById(`chip-${stepIdx}`);
  if (chip) { chip.classList.add("active"); chip.scrollIntoView({behavior:"smooth",inline:"center"}); }
}

// ════════════════════════════════════════════════════════════
//  BOTTOM BAR + SPEED BADGE
// ════════════════════════════════════════════════════════════
function updateBottomBar(remainDistM, remainTimeS, speedKmh) {
  const mins = Math.round(remainTimeS / 60), secs = Math.round(remainTimeS % 60);
  document.getElementById("etaVal").textContent = mins > 0 ? `${mins} min` : `${secs} s`;
  document.getElementById("distVal").textContent = remainDistM >= 1000
    ? `${(remainDistM/1000).toFixed(1)} km` : `${Math.round(remainDistM)} m`;
  const spd = Math.round(speedKmh);
  document.getElementById("spdVal").textContent   = spd;
  document.getElementById("speedNum").textContent  = spd;
  document.getElementById("speedBadge").classList.toggle("over", spd > 80);
}

// ════════════════════════════════════════════════════════════
//  SIMULATION / ANIMATION LOOP
// ════════════════════════════════════════════════════════════
function beginSimulation() {
  G.isRunning = true; G.currentCoordIdx = 0; G.segProgress = 0;
  G.elapsedDistM = 0; G.lastTs = null; G.currentStepIdx = 0;
  updateNavCard(0);
  _startPositionBroadcast();
  requestAnimationFrame(animationTick);
}

function animationTick(ts) {
  if (!G.isRunning) return;
  if (G.lastTs === null) { G.lastTs = ts; requestAnimationFrame(animationTick); return; }
  const realDt    = ((ts - G.lastTs) / 1000) * G.simSpeed;
  G.lastTs        = ts;
  const speedMs   = AMBULANCE_SPEED_KMH * 1000 / 3600;
  const distFrame = speedMs * realDt;
  advanceAmbulance(distFrame);
  requestAnimationFrame(animationTick);
}

function advanceAmbulance(distM) {
  let remaining = distM;
  while (remaining > 0) {
    if (G.currentCoordIdx >= G.routeCoords.length - 1) { onArrived(); return; }
    const p1 = G.routeCoords[G.currentCoordIdx];
    const p2 = G.routeCoords[G.currentCoordIdx + 1];
    const segLen   = haversineM(p1[0],p1[1],p2[0],p2[1]);
    const doneM    = G.segProgress * segLen;
    const remainSeg = segLen - doneM;
    if (remaining >= remainSeg) {
      remaining -= remainSeg; G.elapsedDistM += remainSeg;
      G.currentCoordIdx++; G.segProgress = 0;
      updateStepFromCoord(G.currentCoordIdx);
    } else {
      G.segProgress  += remaining / Math.max(segLen, 0.01);
      G.elapsedDistM += remaining; remaining = 0;
    }
  }
  if (G.currentCoordIdx >= G.routeCoords.length - 1) { onArrived(); return; }

  const p1 = G.routeCoords[G.currentCoordIdx];
  const p2 = G.routeCoords[G.currentCoordIdx + 1];
  const lat = p1[0] + (p2[0]-p1[0]) * G.segProgress;
  const lng = p1[1] + (p2[1]-p1[1]) * G.segProgress;
  const headDeg = ((Math.atan2(p2[1]-p1[1], p2[0]-p1[0]) * 180/Math.PI) + 360) % 360;
  G.heading = headDeg * Math.PI / 180;

  // Update marker
  G.ambMarker.setLatLng([lat,lng]);
  G.ambMarker.setIcon(makeAmbIcon(headDeg - 90));

  // Follow map (slightly ahead)
  const R = 0.0007, rad = headDeg * Math.PI / 180;
  G.map.panTo([lat + Math.cos(rad)*R, lng + Math.sin(rad)*R], {animate:true,duration:0.15});

  // UI
  const remDist = G.totalDistM - G.elapsedDistM;
  const remTime = remDist / (AMBULANCE_SPEED_KMH * 1000/3600);
  updateBottomBar(remDist, remTime, AMBULANCE_SPEED_KMH);
}

function updateStepFromCoord(coordIdx) {
  let cumDist = 0;
  for (let s = 0; s < G.steps.length; s++) {
    cumDist += G.steps[s].distance;
    const estCoord = Math.round((cumDist / G.totalDistM) * G.routeCoords.length);
    if (coordIdx <= estCoord && s !== G.currentStepIdx) {
      G.currentStepIdx = s; updateNavCard(s); break;
    }
  }
}

// ════════════════════════════════════════════════════════════
//  ARRIVE / STOP
// ════════════════════════════════════════════════════════════
function onArrived() {
  G.isRunning = false;
  _stopPositionBroadcast();
  if (G.socketIO && G.myAmbId) {
    G.socketIO.emit("driver_offline", { amb_id: G.myAmbId });
    G.myAmbId = null;
  }
  document.getElementById("turnArrowBox").textContent = "⭐";
  document.getElementById("turnArrowBox").style.background = "#22c55e";
  document.getElementById("turnStreet").textContent = "Arrived at destination!";
  document.getElementById("turnDist").textContent   = "0 m";
  document.getElementById("etaVal").textContent     = "0 s";
  document.getElementById("distVal").textContent    = "0 m";
  document.getElementById("spdVal").textContent     = "0";
  document.getElementById("speedNum").textContent   = "0";
  showToast("✅ Ambulance has arrived at the hospital!");
  if (G.destMarker) G.ambMarker?.setLatLng(G.destMarker.getLatLng());
}

function markArrived() { onArrived(); }

function stopSimulation() {
  G.isRunning = false;
  _stopPositionBroadcast();
  if (G.socketIO && G.myAmbId) {
    G.socketIO.emit("driver_offline", { amb_id: G.myAmbId });
    G.myAmbId = null;
  }
  document.getElementById("turnStreet").textContent = "Simulation stopped.";
  document.getElementById("setupModal").style.display = "flex";
}

// ════════════════════════════════════════════════════════════
//  UTILS
// ════════════════════════════════════════════════════════════
function haversineM(lat1, lng1, lat2, lng2) {
  const R=6_371_000, p1=lat1*Math.PI/180, p2=lat2*Math.PI/180;
  const dp=(lat2-lat1)*Math.PI/180, dl=(lng2-lng1)*Math.PI/180;
  const a=Math.sin(dp/2)**2+Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;
  return 2*R*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
}

let _toastTimer = null;
function showToast(msg) {
  const el = document.getElementById("corridorToast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
}
