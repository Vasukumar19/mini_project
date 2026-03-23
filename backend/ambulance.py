"""
ambulance.py
Ambulance model: GPS position, destination, severity, route path,
and smooth position interpolation for animation.
"""
import math
import time


class Ambulance:
    _counter = 0

    def __init__(self, origin: int, destination: int, severity: int,
                 network, dispatch_tick: int = 0):
        Ambulance._counter += 1
        self.id = f"AMB-{Ambulance._counter:03d}"
        self.origin       = origin
        self.destination  = destination
        self.severity     = severity          # 1-10 (10 = critical)
        self.network      = network
        self.dispatch_tick = dispatch_tick
        self.arrival_tick  = None

        self.path: list       = []            # list of node ids
        self.path_index: int  = 0            # index into path
        self.progress: float  = 0.0          # 0→1 between current and next node

        self.current_node = origin
        node = network.nodes[origin]
        self.x: float = float(node["x"])
        self.y: float = float(node["y"])

        self.speed: float     = 90.0         # km/h (emergency vehicle)
        self.status: str      = "waiting"    # waiting | en_route | arrived
        self.waiting_time: float = 0.0
        self.heading: float   = 0.0          # radians, for dead-reckoning

    # ------------------------------------------------------------------ path
    def set_path(self, path: list):
        self.path       = path[:]
        self.path_index = 0
        self.progress   = 0.0
        if path:
            self.current_node = path[0]
            self.status = "en_route"

    def reroute(self, new_path: list):
        """Dynamic re-route: splice in new path from current position."""
        self.set_path(new_path)

    # ------------------------------------------------------------------ move
    def update_position(self, tick_dt: float = 0.5):
        """Advance ambulance along path by tick_dt seconds."""
        if self.status == "arrived" or len(self.path) < 2:
            return
        if self.status == "waiting":
            self.waiting_time += tick_dt
            return

        if self.path_index >= len(self.path) - 1:
            self.status = "arrived"
            dest = self.network.nodes[self.destination]
            self.x, self.y = float(dest["x"]), float(dest["y"])
            return

        n1 = self.network.nodes[self.path[self.path_index]]
        n2 = self.network.nodes[self.path[self.path_index + 1]]

        # Speed: pixels/tick (SPACING=70px ~ 70m, speed in km/h)
        dist_px = math.hypot(n2["x"] - n1["x"], n2["y"] - n1["y"])
        speed_px_per_s = self.speed * 70 / 3.6   # rough conversion
        step = (speed_px_per_s * tick_dt) / max(dist_px, 1.0)
        self.progress = min(self.progress + step, 1.0)

        # Heading for dead-reckoning
        self.heading = math.atan2(n2["y"] - n1["y"], n2["x"] - n1["x"])

        self.x = n1["x"] + (n2["x"] - n1["x"]) * self.progress
        self.y = n1["y"] + (n2["y"] - n1["y"]) * self.progress

        if self.progress >= 1.0:
            self.progress   = 0.0
            self.path_index += 1
            if self.path_index < len(self.path):
                self.current_node = self.path[self.path_index]

    # ------------------------------------------------------------------ getters
    def nodes_ahead(self) -> list:
        """Return upcoming nodes on path (for green corridor planning)."""
        if self.path_index >= len(self.path):
            return []
        return self.path[self.path_index:]

    def distance_to_node(self, nid: int) -> float:
        node = self.network.nodes[nid]
        return math.hypot(node["x"] - self.x, node["y"] - self.y)

    # ------------------------------------------------------------------ serial
    def to_dict(self) -> dict:
        # Interpolate real-world lat/lng between current and next node
        lat, lng = self._interp_latlng()
        return {
            "id":           self.id,
            "x":            round(self.x, 2),
            "y":            round(self.y, 2),
            "lat":          lat,
            "lng":          lng,
            "severity":     self.severity,
            "status":       self.status,
            "path":         self.path,
            "path_index":   self.path_index,
            "current_node": self.current_node,
            "destination":  self.destination,
            "origin":       self.origin,
            "speed":        self.speed,
            "heading":      round(self.heading, 4),
            "dispatch_tick": self.dispatch_tick,
        }

    def _interp_latlng(self) -> tuple:
        """Interpolate lat/lng between the two grid nodes the ambulance is between."""
        if not self.path or self.path_index >= len(self.path) - 1:
            n = self.network.nodes.get(self.current_node, {})
            return n.get("lat", 17.3850), n.get("lng", 78.4867)
        n1 = self.network.nodes[self.path[self.path_index]]
        n2 = self.network.nodes[self.path[self.path_index + 1]]
        p  = self.progress
        lat = n1["lat"] + (n2["lat"] - n1["lat"]) * p
        lng = n1["lng"] + (n2["lng"] - n1["lng"]) * p
        return round(lat, 7), round(lng, 7)
