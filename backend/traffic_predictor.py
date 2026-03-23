"""
traffic_predictor.py
Moving-average traffic density predictor.
Maintains a window of past density readings per edge and provides
forecast values used by the signal controller and route optimizer.
"""
from collections import deque
import random


class TrafficPredictor:
    def __init__(self, window: int = 10):
        """window: how many past ticks to average over."""
        self.window = window
        # edge_key -> deque of density readings
        self._history: dict = {}

    # ------------------------------------------------------------------ update
    def observe(self, edge_key: tuple, density: float):
        """Record a new density observation for an edge."""
        if edge_key not in self._history:
            self._history[edge_key] = deque(maxlen=self.window)
        self._history[edge_key].append(density)

    def observe_all(self, network):
        """Observe current density for every edge in the network."""
        for key, e in network.edges.items():
            self.observe(key, e["density"])

    # ------------------------------------------------------------------ predict
    def predict_density(self, edge_key: tuple, horizon: int = 1) -> float:
        """
        Moving-average forecast.
        horizon: how many ticks ahead to predict (currently linear extrapolation).
        """
        hist = self._history.get(edge_key)
        if not hist or len(hist) < 2:
            return 0.5  # default medium density

        avg = sum(hist) / len(hist)

        # Simple trend: last reading vs average
        trend = (hist[-1] - hist[0]) / len(hist)
        predicted = avg + trend * horizon
        return max(0.0, min(1.0, predicted))

    def predict_all(self, network, horizon: int = 1) -> dict:
        """Return {edge_key: predicted_density} for all edges."""
        result = {}
        for key in network.edges:
            result[key] = self.predict_density(key, horizon)
        return result

    # ------------------------------------------------------------------ congestion flag
    def is_congested(self, edge_key: tuple, threshold: float = 0.75) -> bool:
        return self.predict_density(edge_key) >= threshold

    def congested_edges(self, network, threshold: float = 0.75) -> list:
        return [k for k in network.edges if self.is_congested(k, threshold)]
