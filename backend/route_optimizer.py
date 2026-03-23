"""
route_optimizer.py
A* algorithm with travel-time heuristic.
Edge weight = distance/speed + queue_delay + signal_delay  (see road_network.py)
Supports dynamic re-routing when edges become blocked or too congested.
"""
import heapq
import math
from typing import Optional


class RouteOptimizer:
    def __init__(self, network, congestion_threshold: float = 0.85):
        self.network = network
        self.congestion_threshold = congestion_threshold  # density above this → treated as slow

    # ------------------------------------------------------------------ A*
    def find_route(self, start: int, goal: int,
                   weather_factor: float = 1.0,
                   blocked_edges: Optional[set] = None,
                   avoid_congested: bool = False) -> list:
        """
        Returns a list of node ids from start → goal (inclusive).
        Uses A* with Euclidean-distance / max_speed as heuristic.
        """
        if start == goal:
            return [start]

        blocked_edges = blocked_edges or set()

        def heuristic(n: int) -> float:
            a = self.network.nodes[n]
            b = self.network.nodes[goal]
            return math.hypot(a["x"] - b["x"], a["y"] - b["y"]) / 80.0

        # heap entries: (f_score, g_score, node_id)
        open_heap = [(heuristic(start), 0.0, start)]
        came_from: dict = {}
        g_score: dict = {start: 0.0}

        while open_heap:
            f, g, current = heapq.heappop(open_heap)

            if current == goal:
                return self._reconstruct(came_from, current)

            if g > g_score.get(current, math.inf):
                continue  # stale entry

            for neighbor in self.network.adjacency.get(current, []):
                edge_key = (current, neighbor)
                if edge_key in blocked_edges:
                    continue

                e = self.network.edges.get(edge_key)
                if e is None or e["blocked"]:
                    continue

                if avoid_congested and e["density"] > self.congestion_threshold:
                    continue

                w = self.network.get_weight(current, neighbor, weather_factor)
                if w == math.inf:
                    continue

                tg = g + w
                if tg < g_score.get(neighbor, math.inf):
                    came_from[neighbor] = current
                    g_score[neighbor]   = tg
                    heapq.heappush(open_heap, (tg + heuristic(neighbor), tg, neighbor))

        # Fallback: no path found → try without congestion avoidance
        if avoid_congested:
            return self.find_route(start, goal, weather_factor, blocked_edges, False)
        return []

    # ------------------------------------------------------------------ ETA
    def calculate_eta(self, path: list, weather_factor: float = 1.0) -> float:
        """Total travel time (seconds) for the given path."""
        if len(path) < 2:
            return 0.0
        return sum(
            self.network.get_weight(path[i], path[i + 1], weather_factor)
            for i in range(len(path) - 1)
        )

    # ------------------------------------------------------------------ reroute
    def reroute_if_needed(self, ambulance, weather_factor: float = 1.0,
                          blocked_edges: Optional[set] = None) -> bool:
        """
        Check if the ambulance's current path is still valid.
        If any upcoming edge is blocked or over-congested, recompute.
        Returns True if a new route was set.
        """
        upcoming = ambulance.nodes_ahead()
        if len(upcoming) < 2:
            return False

        needs_reroute = False
        for i in range(len(upcoming) - 1):
            e = self.network.edges.get((upcoming[i], upcoming[i + 1]))
            if e is None or e["blocked"]:
                needs_reroute = True
                break
            if e["density"] > self.congestion_threshold:
                needs_reroute = True
                break

        if needs_reroute:
            new_path = self.find_route(
                ambulance.current_node, ambulance.destination,
                weather_factor, blocked_edges, avoid_congested=True
            )
            if new_path:
                ambulance.reroute(new_path)
                return True
        return False

    # ------------------------------------------------------------------ helper
    def _reconstruct(self, came_from: dict, current: int) -> list:
        path = [current]
        while current in came_from:
            current = came_from[current]
            path.append(current)
        path.reverse()
        return path
