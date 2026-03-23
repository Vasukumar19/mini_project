"""
real_ambulance.py
Server-side ambulance that navigates along real-world OSRM route coordinates.
Created when:
  - A user dispatches from the Controller UI (click-on-map + OSRM route)
  - A Driver View comes online and registers its route
Position advances each tick along the lat/lng polyline at ambulance speed.
"""
import math
import random


def _haversine_m(lat1, lng1, lat2, lng2) -> float:
    """Haversine distance in metres."""
    R = 6_371_000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a  = math.sin(dp/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return 2 * R * math.atan2(math.sqrt(a), math.sqrt(1-a))


class RealAmbulance:
    _counter = 0

    def __init__(self, route_coords: list, origin_name: str, dest_name: str,
                 severity: int = 8, dispatch_tick: int = 0,
                 source: str = "controller"):
        """
        route_coords : [[lat, lng], …]  (full OSRM geometry coordinates)
        source       : 'controller' | 'driver'
        """
        RealAmbulance._counter += 1
        self.id            = f"AMB-R{RealAmbulance._counter:03d}"
        self.route_coords  = route_coords
        self.origin_name   = origin_name
        self.dest_name     = dest_name
        self.severity      = severity
        self.dispatch_tick = dispatch_tick
        self.arrival_tick  = None
        self.source        = source
        self.speed_kmh     = 85.0

        self.coord_idx  = 0
        self.progress   = 0.0          # 0→1 within current segment
        self.lat        = route_coords[0][0]
        self.lng        = route_coords[0][1]
        self.heading    = 0.0          # radians
        self.status     = "en_route"

        # Pre-compute segment lengths for speed
        self._seg_lens = [
            _haversine_m(route_coords[i][0], route_coords[i][1],
                         route_coords[i+1][0], route_coords[i+1][1])
            for i in range(len(route_coords) - 1)
        ]

    # ------------------------------------------------------------------ advance
    def update(self, tick_dt: float = 0.5):
        if self.status == "arrived":
            return

        speed_ms  = self.speed_kmh * 1000 / 3600
        to_adv_m  = speed_ms * tick_dt

        while to_adv_m > 0:
            if self.coord_idx >= len(self.route_coords) - 1:
                self._arrive()
                return

            seg_len  = self._seg_lens[self.coord_idx]
            done_m   = self.progress * seg_len
            remain_m = seg_len - done_m

            if to_adv_m >= remain_m:
                to_adv_m   -= remain_m
                self.coord_idx += 1
                self.progress   = 0.0
            else:
                self.progress += to_adv_m / max(seg_len, 0.01)
                to_adv_m = 0

        if self.coord_idx >= len(self.route_coords) - 1:
            self._arrive()
            return

        p1 = self.route_coords[self.coord_idx]
        p2 = self.route_coords[self.coord_idx + 1]
        self.lat = p1[0] + (p2[0] - p1[0]) * self.progress
        self.lng = p1[1] + (p2[1] - p1[1]) * self.progress
        self.heading = math.atan2(p2[1] - p1[1], p2[0] - p1[0])

    def _arrive(self):
        self.status    = "arrived"
        self.lat       = self.route_coords[-1][0]
        self.lng       = self.route_coords[-1][1]

    # ------------------------------------------------------------------ export
    def to_dict(self) -> dict:
        return {
            "id":           self.id,
            "lat":          round(self.lat, 7),
            "lng":          round(self.lng, 7),
            "x":            0,
            "y":            0,
            "severity":     self.severity,
            "status":       self.status,
            "path":         [],
            "path_index":   self.coord_idx,
            "current_node": None,
            "destination":  None,
            "origin":       None,
            "speed":        self.speed_kmh,
            "heading":      round(self.heading, 4),
            "dispatch_tick": self.dispatch_tick,
            "route_coords": self.route_coords,
            "origin_name":  self.origin_name,
            "dest_name":    self.dest_name,
            "type":         "real",
            "source":       self.source,
        }
