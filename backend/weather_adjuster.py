"""
weather_adjuster.py
Maps weather conditions to speed multipliers and applies them to edge weights.
Also returns human-readable weather icon and label used by the frontend.
"""


WEATHER_PROFILES = {
    "clear": {
        "speed_factor":  1.00,
        "label":         "Clear",
        "icon":          "☀️",
        "description":   "Normal driving conditions.",
    },
    "rain": {
        "speed_factor":  0.80,
        "label":         "Rain",
        "icon":          "🌧️",
        "description":   "Wet roads – speed reduced 20 %.",
    },
    "fog": {
        "speed_factor":  0.70,
        "label":         "Fog",
        "icon":          "🌫️",
        "description":   "Low visibility – speed reduced 30 %.",
    },
    "snow": {
        "speed_factor":  0.55,
        "label":         "Snow",
        "icon":          "❄️",
        "description":   "Slippery roads – speed reduced 45 %.",
    },
    "storm": {
        "speed_factor":  0.45,
        "label":         "Storm",
        "icon":          "⛈️",
        "description":   "Dangerous conditions – speed reduced 55 %.",
    },
}

DEFAULT_WEATHER = "clear"


class WeatherAdjuster:
    def __init__(self, initial: str = DEFAULT_WEATHER):
        self.set_weather(initial)

    # ------------------------------------------------------------------ set
    def set_weather(self, condition: str):
        condition = condition.lower()
        if condition not in WEATHER_PROFILES:
            condition = DEFAULT_WEATHER
        self._condition = condition
        self._profile   = WEATHER_PROFILES[condition]

    # ------------------------------------------------------------------ get
    @property
    def condition(self) -> str:
        return self._condition

    @property
    def speed_factor(self) -> float:
        return self._profile["speed_factor"]

    @property
    def label(self) -> str:
        return self._profile["label"]

    @property
    def icon(self) -> str:
        return self._profile["icon"]

    # ------------------------------------------------------------------ apply
    def apply_to_network(self, network):
        """
        Recompute current_speed for all edges based on speed_factor.
        Called whenever weather changes.
        """
        factor = self.speed_factor
        for e in network.edges.values():
            # Preserve density-based reduction; also apply weather
            e["current_speed"] = (
                e["speed_limit"]
                * (1.0 - e["density"] * 0.5)   # density effect
                * factor                         # weather effect
            )

    # ------------------------------------------------------------------ info
    def to_dict(self) -> dict:
        return {
            "condition":    self._condition,
            "speed_factor": self.speed_factor,
            "label":        self.label,
            "icon":         self.icon,
        }

    @staticmethod
    def available_conditions() -> list:
        return list(WEATHER_PROFILES.keys())
