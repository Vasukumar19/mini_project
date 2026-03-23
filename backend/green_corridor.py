"""
green_corridor.py
Adaptive green corridor manager.
Computes ETA for each ambulance to each node on its route:
    ETA = sum of edge travel times from current position to target node

Opens a green window [ETA − buffer, ETA + buffer] (in ticks) at each node.
When the simulation tick falls inside a window, the node's corridor_active flag
is set True, causing the signal controller to force the ambulance's phase.
"""


class GreenCorridorManager:
    DEFAULT_BUFFER = 4   # ticks before/after predicted arrival to hold green

    def __init__(self, network, route_optimizer, buffer: int = DEFAULT_BUFFER):
        self.network    = network
        self.optimizer  = route_optimizer
        self.buffer     = buffer
        # {(amb_id, node_id): (open_tick, close_tick)}
        self._windows: dict = {}

    # ------------------------------------------------------------------ plan
    def plan_corridor(self, ambulance, weather_factor: float = 1.0,
                      current_tick: int = 0):
        """
        (Re-)plan green windows for all upcoming nodes on ambulance's route.
        Call this whenever the ambulance gets a new route or the tick changes.
        """
        path = ambulance.nodes_ahead()
        if len(path) < 2:
            return

        cumulative_tt = 0.0  # travel time in seconds from current position
        for i in range(len(path) - 1):
            w = self.network.get_weight(path[i], path[i + 1], weather_factor)
            cumulative_tt += w
            # Convert travel time (s) → ticks  (0.5 s / tick)
            eta_ticks = current_tick + int(cumulative_tt / 0.5)
            nid = path[i + 1]
            self._windows[(ambulance.id, nid)] = (
                eta_ticks - self.buffer,
                eta_ticks + self.buffer,
            )

    # ------------------------------------------------------------------ activate
    def update_corridor_flags(self, ambulances: list, current_tick: int):
        """
        Set node["corridor_active"] based on whether the current tick falls
        inside any ambulance's green window for that node.
        Call once per tick AFTER plan_corridor().
        """
        # Reset all corridor flags
        for node in self.network.nodes.values():
            node["corridor_active"] = False

        for amb in ambulances:
            if amb.status != "en_route":
                continue
            for nid in amb.nodes_ahead():
                key = (amb.id, nid)
                window = self._windows.get(key)
                if window:
                    t_open, t_close = window
                    if t_open <= current_tick <= t_close:
                        self.network.nodes[nid]["corridor_active"] = True

    # ------------------------------------------------------------------ cleanup
    def remove_ambulance(self, ambulance_id: str):
        """Remove all windows for a departed ambulance."""
        to_del = [k for k in self._windows if k[0] == ambulance_id]
        for k in to_del:
            del self._windows[k]

    def active_corridor_nodes(self) -> list:
        return [nid for nid, node in self.network.nodes.items()
                if node["corridor_active"]]
