"""
communication_handler.py
Simulates GPS communication latency and packet loss.
Uses dead-reckoning to predict position when updates are delayed:
    predicted_position = last_position + speed × elapsed_time × heading_vector
"""
import math
import time
import random


class CommunicationDelayHandler:
    def __init__(self, avg_delay_s: float = 1.5, loss_probability: float = 0.08):
        """
        avg_delay_s      : mean GPS update delay in seconds
        loss_probability : probability that a GPS packet is lost entirely
        """
        self.avg_delay  = avg_delay_s
        self.loss_prob  = loss_probability
        # ambulance_id -> last received GPS record
        self._buffer: dict = {}
        self._stats = {"received": 0, "lost": 0, "predicted": 0}

    # ------------------------------------------------------------------ receive
    def receive_update(self, ambulance_id: str, x: float, y: float,
                       speed_kmh: float, heading_rad: float) -> bool:
        """
        Simulate receiving a GPS update from the ambulance.
        Returns False if the packet was lost (simulated).
        """
        if random.random() < self.loss_prob:
            self._stats["lost"] += 1
            return False  # Packet lost – buffer unchanged

        delay = random.expovariate(1.0 / max(self.avg_delay, 0.1))
        self._buffer[ambulance_id] = {
            "x":         x,
            "y":         y,
            "speed":     speed_kmh,
            "heading":   heading_rad,
            "timestamp": time.monotonic(),
            "delay":     delay,
        }
        self._stats["received"] += 1
        return True

    # ------------------------------------------------------------------ predict
    def predict_position(self, ambulance_id: str) -> tuple | None:
        """
        Dead-reckoning: predict current position given the last GPS fix.
        predicted_pos = last_pos + speed_pxps × elapsed × heading_vector
        Returns (x, y) or None if no data available.
        """
        rec = self._buffer.get(ambulance_id)
        if rec is None:
            return None

        elapsed = (time.monotonic() - rec["timestamp"]) + rec["delay"]
        # Convert km/h → pixels/second  (SPACING=70px ≈ 70 m)
        speed_pxps = rec["speed"] * 70.0 / 3600.0
        dx = math.cos(rec["heading"]) * speed_pxps * elapsed
        dy = math.sin(rec["heading"]) * speed_pxps * elapsed

        self._stats["predicted"] += 1
        return (rec["x"] + dx, rec["y"] + dy)

    # ------------------------------------------------------------------ update ambulance
    def update_ambulance(self, ambulance) -> tuple:
        """
        Call this every tick:
        1. Push actual position into buffer (may be lost)
        2. If lost, return dead-reckoned position; else return actual
        """
        sent = self.receive_update(
            ambulance.id, ambulance.x, ambulance.y,
            ambulance.speed, ambulance.heading
        )
        if not sent:
            predicted = self.predict_position(ambulance.id)
            if predicted:
                return predicted
        return (ambulance.x, ambulance.y)

    # ------------------------------------------------------------------ stats
    def get_stats(self) -> dict:
        return dict(self._stats)
