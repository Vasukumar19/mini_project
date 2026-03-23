"""
performance_evaluator.py
Tracks and computes system performance metrics:
  - Average ambulance response time (seconds / ticks)
  - Traffic throughput (vehicles discharged per tick, estimated)
  - Average vehicle waiting time (from queue model)
  - Estimated CO₂ emissions (g/km) based on speed and density
  - Active ambulance count
"""
from collections import deque
import math


# Emission factors (g CO₂ / km) from COPERT model (passenger car, petrol)
def _emission_factor(speed_kmh: float) -> float:
    """
    Approximation: emission peaks at very low speed (idling) and decreases as
    speed rises to ~80 km/h, then slightly rises again.
    """
    if speed_kmh < 5:
        return 220.0   # near-stop idling
    # Bell-curve-like: min around 70-80 km/h
    return 180.0 * (1. + ((speed_kmh - 75.0) ** 2) / 8000.0) * (5.0 / speed_kmh) ** 0.3


class PerformanceEvaluator:
    TICK_DT = 0.5   # seconds per simulation tick

    def __init__(self, history_len: int = 100):
        self.history_len = history_len
        # Rolling windows
        self._response_times: deque  = deque(maxlen=history_len)  # seconds
        self._throughputs:    deque  = deque(maxlen=history_len)   # veh/tick
        self._wait_times:     deque  = deque(maxlen=history_len)   # sec
        self._co2_history:    deque  = deque(maxlen=history_len)   # g/tick

        self._total_dispatched  = 0
        self._total_arrived     = 0
        self._current_tick      = 0

    # ------------------------------------------------------------------ update
    def update(self, tick: int, ambulances: list,
               queue_model, network):
        self._current_tick = tick

        # --- Response time: record arrived ambulances this tick
        for amb in ambulances:
            if amb.status == "arrived" and amb.arrival_tick is None:
                amb.arrival_tick = tick
                response_s = (tick - amb.dispatch_tick) * self.TICK_DT
                self._response_times.append(response_s)
                self._total_arrived += 1

        # --- Throughput: total vehicles discharged (approx from queue model)
        avg_q = queue_model.network_average_queue()
        # departure_rate_green ≈ 3.5 veh/tick per node with green → average across nodes
        n_intersections = len(network.nodes)
        # Roughly half nodes are green in each direction alternately
        throughput = (n_intersections * 3.5 * 0.5) - avg_q * 0.1
        self._throughputs.append(max(0.0, throughput))

        # --- Wait time (seconds): from queue model average
        wait_s = avg_q / 3.5 * self.TICK_DT   # queue / departure_rate
        self._wait_times.append(wait_s)

        # --- CO₂: aggregate over all edges
        total_co2 = 0.0
        for e in network.edges.values():
            spd = max(e["current_speed"], 1.0)
            density_factor = e["density"]          # fraction of capacity
            # vehicles on edge ≈ density × (distance/15)  (15 m headway)
            n_vehicles = density_factor * (e["distance"] / 15.0)
            # CO₂ per tick = emission_factor[g/km] × speed[km/h] × dt[h]
            co2_per_tick = _emission_factor(spd) * spd * (self.TICK_DT / 3600.0) * n_vehicles
            total_co2 += co2_per_tick
        self._co2_history.append(total_co2)

    def record_dispatch(self):
        self._total_dispatched += 1

    # ------------------------------------------------------------------ averages
    @property
    def avg_response_time(self) -> float:
        if not self._response_times:
            return 0.0
        return round(sum(self._response_times) / len(self._response_times), 1)

    @property
    def avg_throughput(self) -> float:
        if not self._throughputs:
            return 0.0
        return round(sum(self._throughputs) / len(self._throughputs), 1)

    @property
    def avg_wait_time(self) -> float:
        if not self._wait_times:
            return 0.0
        return round(sum(self._wait_times) / len(self._wait_times), 2)

    @property
    def avg_co2(self) -> float:
        if not self._co2_history:
            return 0.0
        return round(sum(self._co2_history) / len(self._co2_history), 1)

    # ------------------------------------------------------------------ export
    def to_dict(self) -> dict:
        return {
            "avg_response_time_s": self.avg_response_time,
            "avg_throughput_vph":  self.avg_throughput,
            "avg_wait_time_s":     self.avg_wait_time,
            "avg_co2_g_tick":      self.avg_co2,
            "total_dispatched":    self._total_dispatched,
            "total_arrived":       self._total_arrived,
            "response_history":    list(self._response_times)[-20:],
            "throughput_history":  list(self._throughputs)[-20:],
        }
