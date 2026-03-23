"""
central_controller.py
Master simulation controller — orchestrates all modules.
Runs a tick-based simulation loop (0.5 s per tick by default).
Thread-safe state: all mutations are protected by a lock.
"""
import threading
import random
import time
from typing import Callable, Optional

from .road_network      import RoadNetwork
from .ambulance         import Ambulance
from .real_ambulance    import RealAmbulance
from .communication_handler import CommunicationDelayHandler
from .emergency_scheduler   import EmergencyScheduler
from .route_optimizer       import RouteOptimizer
from .traffic_predictor     import TrafficPredictor
from .signal_controller     import SignalController
from .queue_model           import QueueModel
from .safety_controller     import SafetyController
from .green_corridor        import GreenCorridorManager
from .incident_detector     import IncidentDetector
from .weather_adjuster      import WeatherAdjuster
from .performance_evaluator import PerformanceEvaluator


class CentralController:
    TICK_DT = 0.5   # seconds per tick

    def __init__(self, rows: int = 20, cols: int = 20):
        self._lock = threading.Lock()
        self.tick_count = 0
        self.running    = False

        # ── Road network ──────────────────────────────────────────────────────
        self.network  = RoadNetwork(rows, cols)

        # ── Modules ───────────────────────────────────────────────────────────
        self.comm_handler   = CommunicationDelayHandler()
        self.scheduler      = EmergencyScheduler()
        self.optimizer      = RouteOptimizer(self.network)
        self.predictor      = TrafficPredictor(window=12)
        self.queue_model    = QueueModel(self.network)
        self.signal_ctrl    = SignalController(self.network)
        self.safety_ctrl    = SafetyController(self.network)
        self.corridor_mgr   = GreenCorridorManager(self.network, self.optimizer)
        self.incident_det   = IncidentDetector(self.network, auto_prob=0.003)
        self.weather        = WeatherAdjuster("clear")
        self.evaluator      = PerformanceEvaluator()

        # ── State ─────────────────────────────────────────────────────────────
        self.ambulances: list       = []   # grid-simulated ambulances
        self.real_ambulances: dict  = {}   # id -> RealAmbulance (OSRM-routed)
        self._city_dict: Optional[dict] = None   # cached city JSON

        # Callback called after every tick with serialised state
        self._on_tick: Optional[Callable] = None

    # ================================================================= public API
    def set_on_tick(self, callback: Callable):
        self._on_tick = callback

    def get_city_data(self) -> dict:
        if self._city_dict is None:
            self._city_dict = self.network.to_dict()
        return self._city_dict

    def dispatch_ambulance(self, severity: int = None) -> dict:
        """Spawn a new ambulance from a random origin to a random destination."""
        with self._lock:
            if severity is None:
                severity = random.randint(5, 10)
            origin = self.network.random_node()
            dest   = self.network.random_node()
            while dest == origin:
                dest = self.network.random_node()

            amb = Ambulance(origin, dest, severity, self.network,
                            dispatch_tick=self.tick_count)
            path = self.optimizer.find_route(
                origin, dest, self.weather.speed_factor)
            if path:
                amb.set_path(path)
                self.corridor_mgr.plan_corridor(
                    amb, self.weather.speed_factor, self.tick_count)
            self.ambulances.append(amb)
            self.evaluator.record_dispatch()
            return amb.to_dict()

    def dispatch_ambulance_specific(self, origin: int, dest: int,
                                    severity: int) -> dict:
        with self._lock:
            amb = Ambulance(origin, dest, severity, self.network,
                            dispatch_tick=self.tick_count)
            path = self.optimizer.find_route(
                origin, dest, self.weather.speed_factor)
            if path:
                amb.set_path(path)
                self.corridor_mgr.plan_corridor(
                    amb, self.weather.speed_factor, self.tick_count)
            self.ambulances.append(amb)
            self.evaluator.record_dispatch()
            return amb.to_dict()

    def add_real_ambulance(self, route_coords: list, origin_name: str,
                            dest_name: str, severity: int = 8,
                            source: str = "controller") -> dict:
        """Add an OSRM-routed real ambulance (from controller UI or driver view)."""
        with self._lock:
            ra = RealAmbulance(route_coords, origin_name, dest_name,
                               severity, self.tick_count, source)
            self.real_ambulances[ra.id] = ra
            self.evaluator.record_dispatch()
            return ra.to_dict()

    def update_driver_position(self, amb_id: str, lat: float, lng: float,
                               heading: float, speed: float, status: str):
        """Update position from driver view live telemetry."""
        with self._lock:
            ra = self.real_ambulances.get(amb_id)
            if ra:
                ra.lat     = lat
                ra.lng     = lng
                ra.heading = heading
                ra.speed_kmh = speed
                ra.status  = status

    def remove_real_ambulance(self, amb_id: str):
        with self._lock:
            self.real_ambulances.pop(amb_id, None)

    def set_weather(self, condition: str):
        with self._lock:
            self.weather.set_weather(condition)
            self.weather.apply_to_network(self.network)
            # Invalidate city cache so frontend gets updated edge speeds
            self._city_dict = None
            # Reroute all active ambulances
            blocked = self.incident_det.blocked_edges
            for amb in self.ambulances:
                if amb.status == "en_route":
                    new_path = self.optimizer.find_route(
                        amb.current_node, amb.destination,
                        self.weather.speed_factor, blocked)
                    if new_path:
                        amb.set_path(new_path)
                        self.corridor_mgr.plan_corridor(
                            amb, self.weather.speed_factor, self.tick_count)

    def trigger_incident(self) -> dict:
        with self._lock:
            inc = self.incident_det.trigger_manual(self.tick_count)
            # Reroute ambulances that use the blocked edge
            self._reroute_all()
            return {
                "from": inc["from"],
                "to":   inc["to"],
                "type": inc["type"],
            }

    # ================================================================= tick loop
    def tick(self) -> dict:
        """Execute one simulation tick. Returns serialisable state dict."""
        with self._lock:
            t = self.tick_count
            wf = self.weather.speed_factor

            # 1. Weather: update edge speeds
            self.weather.apply_to_network(self.network)

            # 2. Traffic: random-walk densities + predictor update
            self.network.update_density(wf)
            self.predictor.observe_all(self.network)

            # 3. Incident detection + auto-clear
            self.incident_det.detect(t)
            cleared = self.incident_det.auto_clear(t, clear_after=80)
            if cleared:
                self._reroute_all()

            # 4. Update ambulance GPS (with comm delay simulation)
            for amb in self.ambulances:
                if amb.status == "en_route":
                    self.comm_handler.update_ambulance(amb)
                    # Dynamic re-route if path is blocked
                    self.optimizer.reroute_if_needed(
                        amb, wf, self.incident_det.blocked_edges)
                    # Re-plan corridor after reroute
                    self.corridor_mgr.plan_corridor(amb, wf, t)

            # 5. Move ambulances
            for amb in self.ambulances:
                amb.update_position(self.TICK_DT)

            # 6. Emergency scheduling
            en_route = [a for a in self.ambulances if a.status == "en_route"]
            grants   = self.scheduler.schedule(en_route, self.network)

            # 7. Green corridor flags
            self.corridor_mgr.update_corridor_flags(en_route, t)

            # 8. Signal control (RL-style) + safety enforcement
            self.signal_ctrl.update_all(self.queue_model, grants)
            self.safety_ctrl.apply_all(self.signal_ctrl, grants)

            # 9. Queue model update
            sig_snap = self.signal_ctrl.phase_snapshot()
            self.queue_model.update(sig_snap, wf)

            # 10. Performance evaluation
            self.evaluator.update(t, self.ambulances, self.queue_model, self.network)

            # 10. Update real ambulances (OSRM-routed)
            for ra in list(self.real_ambulances.values()):
                ra.update(self.TICK_DT)
                if ra.status == "arrived" and ra.arrival_tick is None:
                    ra.arrival_tick = t
                    self.evaluator.record_dispatch()  # count arrived

            # 11. Cleanup arrived ambulances (keep for 20 more ticks)
            self.ambulances = [
                a for a in self.ambulances
                if not (a.status == "arrived" and
                        a.arrival_tick is not None and
                        t - a.arrival_tick > 20)
            ]
            # Cleanup real ambulances after 30 ticks
            for rid in [k for k, v in self.real_ambulances.items()
                        if v.status == "arrived" and v.arrival_tick is not None
                        and t - v.arrival_tick > 30]:
                del self.real_ambulances[rid]

            self.tick_count += 1

            state = self._build_state(sig_snap)

        if self._on_tick:
            self._on_tick(state)
        return state

    # ================================================================= helpers
    def _reroute_all(self):
        """Reroute all en-route ambulances (no lock — called under lock)."""
        blocked = self.incident_det.blocked_edges
        wf = self.weather.speed_factor
        for amb in self.ambulances:
            if amb.status == "en_route":
                new_path = self.optimizer.find_route(
                    amb.current_node, amb.destination, wf, blocked)
                if new_path:
                    amb.reroute(new_path)
                    self.corridor_mgr.plan_corridor(amb, wf, self.tick_count)

    def _build_state(self, sig_snap: dict) -> dict:
        """Assemble full serialisable state for the frontend."""
        all_ambulances = (
            [a.to_dict() for a in self.ambulances] +
            [ra.to_dict() for ra in self.real_ambulances.values()]
        )
        return {
            "tick":       self.tick_count,
            "ambulances": all_ambulances,
            "signals":    {
                str(nid): {
                    "phase":     sig_snap[nid]["phase"],
                    "emergency": sig_snap[nid]["emergency"],
                    "corridor":  sig_snap[nid]["corridor"],
                }
                for nid in sig_snap
            },
            "incidents":  self.incident_det.to_dict_list(),
            "metrics":    self.evaluator.to_dict(),
            "weather":    self.weather.to_dict(),
            "queue_snap": {
                str(nid): v
                for nid, v in self.queue_model.snapshot().items()
            },
        }

    # ================================================================= run loop
    def start(self, tick_interval: float = TICK_DT):
        self.running = True
        def _loop():
            while self.running:
                self.tick()
                time.sleep(tick_interval)
        t = threading.Thread(target=_loop, daemon=True)
        t.start()

    def stop(self):
        self.running = False
