"""
api_server.py  — Flask + SocketIO server (threading mode)
Two views: / = Controller (Leaflet, all ambulances), /driver = Driver (Leaflet, one ambulance)
"""
import sys
import os
import threading
import time

sys.path.insert(0, os.path.dirname(__file__))

from flask import Flask, render_template, jsonify, request
from flask_socketio import SocketIO, emit

from backend.central_controller import CentralController

# ── App setup ─────────────────────────────────────────────────────────────────
app = Flask(__name__,
            template_folder="templates",
            static_folder="static")
app.config["SECRET_KEY"] = "traffic-mgmt-secret-2024"

socketio = SocketIO(app,
                    cors_allowed_origins="*",
                    async_mode="threading",
                    logger=False,
                    engineio_logger=False)

# ── Controller (20 × 20 = 400 intersections for signal simulation) ────────────
controller = CentralController(rows=20, cols=20)
_tick_interval = 0.6


# ── REST endpoints ─────────────────────────────────────────────────────────────
@app.route("/")
def index():
    return render_template("index.html")


@app.route("/driver")
def driver():
    return render_template("driver.html")


@app.route("/driver/<amb_id>")
def driver_amb(amb_id):
    return render_template("driver.html", amb_id=amb_id)


@app.route("/api/city")
def api_city():
    return jsonify(controller.get_city_data())


# ── WebSocket events ───────────────────────────────────────────────────────────
@socketio.on("connect")
def on_connect():
    emit("city_data", controller.get_city_data())
    emit("state",     controller._build_state(
        controller.signal_ctrl.phase_snapshot()))


# ── Dispatch real ambulance (Controller UI click-on-map, OSRM route provided) ─
@socketio.on("dispatch_real")
def on_dispatch_real(data):
    """
    data = {
      route_coords: [[lat,lng], …],
      origin_name: str,
      dest_name: str,
      severity: int,
      source: 'controller'
    }
    """
    ra = controller.add_real_ambulance(
        route_coords = data["route_coords"],
        origin_name  = data.get("origin_name", "Origin"),
        dest_name    = data.get("dest_name",   "Hospital"),
        severity     = int(data.get("severity", 8)),
        source       = data.get("source", "controller"),
    )
    emit("ambulance_dispatched", ra, broadcast=True)


# ── Driver view comes online ───────────────────────────────────────────────────
@socketio.on("driver_online")
def on_driver_online(data):
    """
    Driver view registers its route so controller can see it.
    data = same as dispatch_real but source='driver'
    """
    data["source"] = "driver"
    ra = controller.add_real_ambulance(
        route_coords = data["route_coords"],
        origin_name  = data.get("origin_name", "Accident"),
        dest_name    = data.get("dest_name",   "Hospital"),
        severity     = int(data.get("severity", 8)),
        source       = "driver",
    )
    emit("driver_registered", {"amb_id": ra["id"]})
    emit("ambulance_dispatched", ra, broadcast=True)


# ── Driver live position update ────────────────────────────────────────────────
@socketio.on("driver_position")
def on_driver_position(data):
    """data = {amb_id, lat, lng, heading, speed, status}"""
    controller.update_driver_position(
        amb_id  = data["amb_id"],
        lat     = float(data["lat"]),
        lng     = float(data["lng"]),
        heading = float(data.get("heading", 0)),
        speed   = float(data.get("speed", 80)),
        status  = data.get("status", "en_route"),
    )


# ── Driver gone (arrived / stopped) ───────────────────────────────────────────
@socketio.on("driver_offline")
def on_driver_offline(data):
    controller.remove_real_ambulance(data.get("amb_id", ""))


# ── Legacy grid-ambulance dispatch (still works) ──────────────────────────────
@socketio.on("dispatch_ambulance")
def on_dispatch(data=None):
    data = data or {}
    severity = int(data.get("severity", 8))
    result   = controller.dispatch_ambulance(severity)
    emit("ambulance_dispatched", result, broadcast=True)


@socketio.on("set_weather")
def on_weather(data):
    condition = data.get("condition", "clear")
    controller.set_weather(condition)
    emit("weather_changed", controller.weather.to_dict(), broadcast=True)


@socketio.on("trigger_incident")
def on_incident(data=None):
    inc = controller.trigger_incident()
    emit("incident_triggered", inc, broadcast=True)


@socketio.on("set_speed")
def on_speed(data):
    global _tick_interval
    factor = float(data.get("factor", 1.0))
    _tick_interval = max(0.15, min(2.0, 0.6 / factor))


# ── Simulation loop ────────────────────────────────────────────────────────────
def _simulation_loop():
    while True:
        try:
            state = controller.tick()
            socketio.emit("tick", state)
        except Exception as e:
            print(f"[Tick error] {e}")
        time.sleep(_tick_interval)


# ── Main ───────────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    print("=" * 60)
    print("  Intelligent Traffic Management System")
    print("  Controller : http://localhost:5000")
    print("  Driver View: http://localhost:5000/driver")
    print("=" * 60)

    sim_thread = threading.Thread(target=_simulation_loop, daemon=True)
    sim_thread.start()

    socketio.run(app, host="0.0.0.0", port=5000, debug=False,
                 allow_unsafe_werkzeug=True)
