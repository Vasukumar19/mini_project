"""
emergency_scheduler.py
Priority-based multi-ambulance scheduler.
When multiple ambulances compete for the same junction, this module
ranks them and grants signal priority to the highest-scoring one.

Priority formula:
    score = w_sev * severity
          + w_dist * (1 / max(distance_px, 1))
          + w_wait * waiting_time
"""
from typing import Optional


class EmergencyScheduler:
    def __init__(self,
                 w_severity: float = 4.0,
                 w_distance: float = 2000.0,
                 w_waiting:  float = 0.05):
        self.w_sev  = w_severity
        self.w_dist = w_distance
        self.w_wait = w_waiting

        # node_id -> currently prioritised ambulance id
        self._priority_grants: dict = {}
        # History: ambulance_id -> last_priority_score
        self._score_history: dict = {}

    # ------------------------------------------------------------------ score
    def _score(self, ambulance, distance_px: float) -> float:
        return (
            self.w_sev  * ambulance.severity
            + self.w_dist / max(distance_px, 1.0)
            + self.w_wait * ambulance.waiting_time
        )

    # ------------------------------------------------------------------ schedule
    def schedule(self, ambulances: list, network) -> dict:
        """
        For every node in the network that has ≥1 ambulance approaching,
        select the highest-priority ambulance.

        Returns:
            {node_id: winning_ambulance_id}
        """
        # Map each upcoming node → list of (ambulance, distance)
        node_candidates: dict = {}

        for amb in ambulances:
            if amb.status != "en_route":
                continue
            for nid in amb.nodes_ahead()[:8]:   # look 8 hops ahead
                dist = amb.distance_to_node(nid)
                if nid not in node_candidates:
                    node_candidates[nid] = []
                node_candidates[nid].append((amb, dist))

        grants: dict = {}
        for nid, candidates in node_candidates.items():
            if len(candidates) == 1:
                amb, _ = candidates[0]
                grants[nid] = amb.id
            else:
                # Break ties by score (highest wins)
                scored = [(self._score(a, d), a, d) for a, d in candidates]
                scored.sort(key=lambda t: t[0], reverse=True)
                winner = scored[0][1]
                grants[nid] = winner.id

                # Log scores for debugging / analytics
                for score, amb, _ in scored:
                    self._score_history[amb.id] = round(score, 3)

        self._priority_grants = grants
        return grants

    # ------------------------------------------------------------------ query
    def get_priority_ambulance(self, node_id: int) -> Optional[str]:
        """Return the ambulance id that has priority at this node, or None."""
        return self._priority_grants.get(node_id)

    def get_score(self, ambulance_id: str) -> float:
        return self._score_history.get(ambulance_id, 0.0)

    def active_grants(self) -> dict:
        return dict(self._priority_grants)
