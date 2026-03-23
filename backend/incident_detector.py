"""
incident_detector.py
Detects road incidents (accidents, breakdowns, construction).
Detection methods (simulated):
  - Speed-drop anomaly: edge current_speed drops > 60 % below speed_limit
  - Random event generator (simulates camera/sensor reports)
  - Manual trigger (from frontend)

Detected incidents are stored and broadcast; affected edges are marked blocked.
"""
import random
import time


SPEED_DROP_THRESHOLD = 0.4   # if current_speed < 40 % of limit → incident


class IncidentDetector:
    def __init__(self, network, auto_prob: float = 0.004):
        """
        auto_prob: probability per tick that a random incident occurs
                   (~0.4 % → roughly one every 250 ticks ≈ 2 min)
        """
        self.network   = network
        self.auto_prob = auto_prob
        # active incidents: {incident_id: {edge, type, tick, cleared}}
        self._incidents: dict = {}
        self._id_counter = 0
        # Edges currently blocked due to incidents
        self.blocked_edges: set = set()

    # ------------------------------------------------------------------ detect
    def detect(self, current_tick: int) -> list:
        """
        Run detection for this tick.
        Returns list of NEW incidents detected.
        """
        new_incidents = []

        # 1. Speed-drop anomaly detection
        for key, e in self.network.edges.items():
            if key in self.blocked_edges:
                continue
            if e["current_speed"] < e["speed_limit"] * SPEED_DROP_THRESHOLD:
                if random.random() < 0.15:   # not every anomaly is an incident
                    inc = self._create_incident(key, "speed_drop", current_tick)
                    new_incidents.append(inc)

        # 2. Random event (camera / crowdsource)
        if random.random() < self.auto_prob:
            key = random.choice(list(self.network.edges.keys()))
            if key not in self.blocked_edges:
                inc = self._create_incident(key, "random_event", current_tick)
                new_incidents.append(inc)

        return new_incidents

    # ------------------------------------------------------------------ manual
    def trigger_manual(self, current_tick: int) -> dict:
        """Frontend button: trigger a random incident immediately."""
        key = random.choice([
            k for k in self.network.edges.keys()
            if k not in self.blocked_edges
        ])
        return self._create_incident(key, "manual", current_tick)

    # ------------------------------------------------------------------ clear
    def auto_clear(self, current_tick: int, clear_after: int = 60) -> list:
        """
        Clear old incidents after clear_after ticks (~30 seconds).
        Returns list of cleared edge keys.
        """
        cleared = []
        for inc_id, inc in list(self._incidents.items()):
            if not inc["cleared"] and current_tick - inc["tick"] >= clear_after:
                inc["cleared"] = True
                eid = inc["edge"]
                self.network.edges[eid]["blocked"] = False
                self.blocked_edges.discard(eid)
                cleared.append(eid)
        return cleared

    # ------------------------------------------------------------------ helpers
    def _create_incident(self, edge_key: tuple, itype: str,
                         tick: int) -> dict:
        self._id_counter += 1
        inc = {
            "id":      self._id_counter,
            "edge":    edge_key,
            "from":    edge_key[0],
            "to":      edge_key[1],
            "type":    itype,
            "tick":    tick,
            "cleared": False,
        }
        # Block the edge
        self.network.edges[edge_key]["blocked"] = True
        self.blocked_edges.add(edge_key)
        self._incidents[self._id_counter] = inc
        return inc

    # ------------------------------------------------------------------ export
    def active_incidents(self) -> list:
        return [i for i in self._incidents.values() if not i["cleared"]]

    def to_dict_list(self) -> list:
        return [
            {
                "id":    i["id"],
                "from":  i["from"],
                "to":    i["to"],
                "type":  i["type"],
                "tick":  i["tick"],
            }
            for i in self.active_incidents()
        ]
