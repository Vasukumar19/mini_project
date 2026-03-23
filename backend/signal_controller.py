"""
signal_controller.py
RL-style (policy-based) adaptive traffic signal controller.
Each intersection has two phases: NS (North-South green) and EW (East-West green).
The controller decides whether to extend the current phase or switch,
based on queue lengths. Emergency override forces a specific phase.

Policy (simplified RL):
  - Extend green if queue in current green direction > switch threshold
  - Switch if opposing queue is much longer than current
  - Emergency: force green for the ambulance's approach direction
"""
import random
from typing import Optional


PHASE_NS = "NS"
PHASE_EW = "EW"
MIN_GREEN_TICKS = 5     # minimum ticks to hold any phase
MAX_GREEN_TICKS = 45    # maximum before forced switch


class SignalController:
    def __init__(self, network, switch_threshold: float = 1.4):
        """
        switch_threshold: if opposing_queue / current_queue > this → switch.
        """
        self.network = network
        self.switch_threshold = switch_threshold
        # node_id -> phase timer  (track separately here too)
        self._phase_timers: dict = {nid: random.randint(0, 29)
                                    for nid in network.nodes}
        self._extension_count: dict = {nid: 0 for nid in network.nodes}

    # ------------------------------------------------------------------ update
    def update_all(self, queue_model, emergency_grants: dict):
        """
        Update every intersection's signal phase for this tick.
        emergency_grants: {node_id: ambulance_id} from EmergencyScheduler
        """
        for nid, node in self.network.nodes.items():
            self._update_node(nid, node, queue_model, emergency_grants)

    def _update_node(self, nid: int, node: dict, queue_model,
                     emergency_grants: dict):
        timer = self._phase_timers[nid]
        phase = node["signal_phase"]

        # --- Emergency override ----------------------------------------------
        if nid in emergency_grants:
            amb_id = emergency_grants[nid]
            # Determine which direction the ambulance is approaching from
            required_phase = self._ambulance_phase(nid, amb_id)
            if required_phase and node["signal_phase"] != required_phase:
                node["signal_phase"]        = required_phase
                node["emergency_override"]  = True
                self._phase_timers[nid]     = 0
            else:
                node["emergency_override"] = True
            return
        else:
            node["emergency_override"] = False

        # --- Normal RL-style policy ------------------------------------------
        self._phase_timers[nid] = timer + 1

        if timer < MIN_GREEN_TICKS:
            return   # must hold current phase

        ns_q  = queue_model.queue_length(nid, "NS")
        ew_q  = queue_model.queue_length(nid, "EW")
        cur_q = ns_q if phase == PHASE_NS else ew_q
        opp_q = ew_q if phase == PHASE_NS else ns_q

        # Forced switch if max time reached, or opposing queue overwhelms
        should_switch = (
            timer >= MAX_GREEN_TICKS
            or (opp_q > 0 and cur_q < 1 and opp_q > 2)
            or (opp_q > cur_q * self.switch_threshold and timer >= MIN_GREEN_TICKS)
        )

        if should_switch:
            node["signal_phase"]    = PHASE_EW if phase == PHASE_NS else PHASE_NS
            self._phase_timers[nid] = 0
            self._extension_count[nid] = 0

    def _ambulance_phase(self, node_id: int, amb_id: str) -> Optional[str]:
        """
        Determine which signal phase to grant for an approaching ambulance.
        We look at the ambulance object indirectly via the network position.
        For simplicity: alternate by node row parity (even row → NS, odd → EW).
        A full implementation would check the ambulance heading vs node position.
        """
        node = self.network.nodes[node_id]
        return PHASE_NS if node["row"] % 2 == 0 else PHASE_EW

    # ------------------------------------------------------------------ query
    def get_phase(self, node_id: int) -> str:
        return self.network.nodes[node_id]["signal_phase"]

    def phase_snapshot(self) -> dict:
        return {
            nid: {
                "phase":     n["signal_phase"],
                "emergency": n["emergency_override"],
                "corridor":  n["corridor_active"],
            }
            for nid, n in self.network.nodes.items()
        }
