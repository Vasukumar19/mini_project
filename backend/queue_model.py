"""
queue_model.py
Per-lane queue model tracking:
  - queue_length   : number of vehicles waiting
  - arrival_rate   : vehicles arriving per tick
  - departure_rate : vehicles departing per tick (depends on signal phase)

Used by SignalController to make phase decisions and by
PerformanceEvaluator to compute average wait times.
"""
import random


class QueueModel:
    def __init__(self, network, base_arrival: float = 2.5, lanes: int = 2):
        self.network = network
        self.lanes   = lanes
        # node_id -> {"NS": len, "EW": len}
        self._queues: dict = {
            nid: {
                "NS": random.uniform(0, 8),
                "EW": random.uniform(0, 8),
            }
            for nid in network.nodes
        }
        # arrival rate per lane per tick (random walk)
        self._arrival: dict = {
            nid: {
                "NS": random.uniform(0.5, base_arrival),
                "EW": random.uniform(0.5, base_arrival),
            }
            for nid in network.nodes
        }
        self._base_arrival = base_arrival
        self._departure_rate_green  = 3.5  # vehicles/tick when green
        self._departure_rate_red    = 0.0  # vehicles/tick when red (no discharge)

    # ------------------------------------------------------------------ update
    def update(self, signal_snapshot: dict, weather_factor: float = 1.0):
        """
        Advance queues by one simulation tick.
        signal_snapshot: {node_id: {"phase": "NS"|"EW", "emergency": bool}}
        """
        dep_green = self._departure_rate_green * weather_factor
        dep_red   = self._departure_rate_red

        for nid, qdict in self._queues.items():
            sig = signal_snapshot.get(nid, {})
            phase = sig.get("phase", "NS")
            emergency = sig.get("emergency", False)

            # Green direction gets high departure; red gets none
            for direction in ("NS", "EW"):
                arr = self._arrival[nid][direction]
                # Random-walk arrival rate
                arr = max(0.1, arr + random.gauss(0, 0.2))
                self._arrival[nid][direction] = min(arr, self._base_arrival * 2)

                if direction == phase or emergency:
                    dep = dep_green
                else:
                    dep = dep_red

                new_q = qdict[direction] + arr - dep
                qdict[direction] = max(0.0, new_q)

    # ------------------------------------------------------------------ query
    def queue_length(self, node_id: int, direction: str) -> float:
        return self._queues.get(node_id, {}).get(direction, 0.0)

    def total_queue(self, node_id: int) -> float:
        q = self._queues.get(node_id, {})
        return q.get("NS", 0.0) + q.get("EW", 0.0)

    def network_average_queue(self) -> float:
        """Average queue length across all intersections."""
        if not self._queues:
            return 0.0
        total = sum(
            q["NS"] + q["EW"]
            for q in self._queues.values()
        )
        return total / len(self._queues)

    def snapshot(self) -> dict:
        """Serialisable snapshot for the frontend heat-map."""
        return {
            nid: {"NS": round(q["NS"], 1), "EW": round(q["EW"], 1)}
            for nid, q in self._queues.items()
        }
