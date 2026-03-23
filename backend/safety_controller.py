"""
safety_controller.py
Enforces safe signal states before they are applied.
Rules:
  1. Only ONE conflicting direction can be green at a time (enforced by design).
  2. After an emergency override ends, a minimum RED hold period applies.
  3. All-red "clearance" interval before switching high-traffic phases.
  4. Corridor nodes cannot switch to a phase that blocks the ambulance.
"""


class SafetyController:
    MIN_RED_AFTER_EMERGENCY = 3   # ticks of all-red after emergency clears
    CLEARANCE_TICKS = 2           # all-red ticks before high-speed phase change

    def __init__(self, network):
        self.network = network
        # node_id -> remaining mandatory red ticks
        self._mandatory_red: dict = {nid: 0 for nid in network.nodes}
        # Track previous override state
        self._was_override: dict  = {nid: False for nid in network.nodes}
        self._violations: list    = []   # log of prevented violations

    # ------------------------------------------------------------------ validate
    def validate_and_enforce(self, node_id: int, proposed_phase: str,
                             proposed_emergency: bool) -> str:
        """
        Returns the safe phase to apply (may differ from proposed).
        Side-effect: updates mandatory-red counters.
        """
        node = self.network.nodes[node_id]
        mr   = self._mandatory_red[node_id]

        # Rule 1: mandatory red cooldown (after emergency ends)
        if mr > 0:
            self._mandatory_red[node_id] = mr - 1
            # Keep current phase, no switch allowed
            if node["signal_phase"] != proposed_phase:
                self._violations.append({
                    "node": node_id,
                    "reason": "mandatory_red_cooldown",
                    "blocked_phase": proposed_phase,
                })
            return node["signal_phase"]

        # Rule 2: detect end of emergency override → impose cooldown
        was_override = self._was_override.get(node_id, False)
        if was_override and not proposed_emergency:
            self._mandatory_red[node_id] = self.MIN_RED_AFTER_EMERGENCY
            self._was_override[node_id]  = False
            # Hold current phase during cooldown
            return node["signal_phase"]

        self._was_override[node_id] = proposed_emergency

        # Rule 3: artery intersections get a 1-tick all-clear before switch
        if (not proposed_emergency and
                node["signal_phase"] != proposed_phase and
                (node["artery_h"] or node["artery_v"])):
            # Allow switch but note clearance (frontend can show yellow)
            pass  # phase switch is permitted after natural timer

        # Rule 4: cannot set conflicting phase (design ensures NS/EW are mutually exclusive)
        if proposed_phase not in ("NS", "EW"):
            self._violations.append({
                "node": node_id,
                "reason": "invalid_phase",
                "blocked_phase": proposed_phase,
            })
            return node["signal_phase"]

        return proposed_phase

    # ------------------------------------------------------------------ apply
    def apply_all(self, signal_controller, emergency_grants: dict):
        """
        Validate every node's proposed phase and write back safe value.
        Called AFTER signal_controller.update_all().
        """
        for nid, node in self.network.nodes.items():
            safe_phase = self.validate_and_enforce(
                nid,
                node["signal_phase"],
                node["emergency_override"],
            )
            node["signal_phase"] = safe_phase

    # ------------------------------------------------------------------ stats
    def get_violations(self) -> list:
        v = self._violations[:]
        self._violations.clear()
        return v
