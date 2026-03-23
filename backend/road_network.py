"""
road_network.py
Large-scale city road network: 20×20 grid = 400 intersections.
Every 5th row/col is an arterial (higher speed limit).
Districts: 3×3 arrangement (Downtown, Business, Airport, etc.)
Edge weights = travel_time = distance/speed + queue_delay + signal_delay
"""
import math
import random


ROWS = 20
COLS = 20
SPACING = 70   # pixels between adjacent intersections

# ── Real-world anchor (Hyderabad, India) ──────────────────────────────────────
# Grid center node (10, 10) maps to the city centre lat/lng.
# Each grid cell ≈ METERS_PER_CELL metres.
CITY_CENTER_LAT  = 17.3850   # Hyderabad city centre
CITY_CENTER_LNG  = 78.4867
GRID_CENTER_ROW  = 10
GRID_CENTER_COL  = 10
METERS_PER_CELL  = 180       # ~180 m between adjacent intersections


def grid_to_latlng(row: int, col: int) -> tuple:
    """Convert (row, col) grid position to real-world (lat, lng) in Hyderabad."""
    d_north_m = (GRID_CENTER_ROW - row) * METERS_PER_CELL
    d_east_m  = (col - GRID_CENTER_COL) * METERS_PER_CELL
    lat = CITY_CENTER_LAT + d_north_m / 111_000
    lng = CITY_CENTER_LNG + d_east_m  / (111_000 * math.cos(math.radians(CITY_CENTER_LAT)))
    return round(lat, 6), round(lng, 6)


DISTRICT_MAP = {
    "Downtown":    (0,        0,        ROWS//3,  COLS//3),
    "Business":    (0,        COLS//3,  ROWS//3,  2*COLS//3),
    "Airport":     (0,        2*COLS//3, ROWS//3, COLS),
    "Residential": (ROWS//3,  0,        2*ROWS//3, COLS//3),
    "CityPark":    (ROWS//3,  COLS//3,  2*ROWS//3, 2*COLS//3),
    "Industrial":  (ROWS//3,  2*COLS//3, 2*ROWS//3, COLS),
    "Suburbs":     (2*ROWS//3, 0,       ROWS,     COLS//3),
    "University":  (2*ROWS//3, COLS//3, ROWS,     2*COLS//3),
    "Port":        (2*ROWS//3, 2*COLS//3, ROWS,   COLS),
}


def _get_district(row: int, col: int) -> str:
    for name, bounds in DISTRICT_MAP.items():
        r0, c0, r1, c1 = bounds
        if r0 <= row < r1 and c0 <= col < c1:
            return name
    return "Unknown"


class RoadNetwork:
    def __init__(self, rows: int = ROWS, cols: int = COLS):
        self.rows = rows
        self.cols = cols
        self.nodes: dict = {}       # node_id -> node dict
        self.edges: dict = {}       # (from_id, to_id) -> edge dict
        self.adjacency: dict = {}   # node_id -> [neighbor_ids]
        random.seed(42)
        self._build_nodes()
        self._build_edges()

    # ------------------------------------------------------------------ helpers
    def node_id(self, row: int, col: int) -> int:
        return row * self.cols + col

    def _is_artery_h(self, row: int) -> bool:
        return row % 5 == 0

    def _is_artery_v(self, col: int) -> bool:
        return col % 5 == 0

    # ------------------------------------------------------------------ build
    def _build_nodes(self):
        for row in range(self.rows):
            for col in range(self.cols):
                nid = self.node_id(row, col)
                artery_h = self._is_artery_h(row)
                artery_v = self._is_artery_v(col)
                self.nodes[nid] = {
                    "id":          nid,
                    "x":           col * SPACING + 60,
                    "y":           row * SPACING + 60,
                    "row":         row,
                    "col":         col,
                    "lat":         grid_to_latlng(row, col)[0],
                    "lng":         grid_to_latlng(row, col)[1],
                    "district":    _get_district(row, col),
                    "artery_h":    artery_h,
                    "artery_v":    artery_v,
                    # Signal state
                    "signal_phase":        "NS",   # NS = N-S green, EW = E-W green
                    "phase_timer":         random.randint(0, 29),
                    "emergency_override":  False,
                    "corridor_active":     False,
                }
                self.adjacency[nid] = []

    def _add_edge(self, fid: int, tid: int, dist: float, speed_limit: float,
                  is_artery: bool = False):
        self.edges[(fid, tid)] = {
            "from":         fid,
            "to":           tid,
            "distance":     dist,
            "speed_limit":  speed_limit,
            "current_speed": speed_limit * random.uniform(0.55, 1.0),
            "queue_delay":  random.uniform(0.5, 4.0),
            "signal_delay": random.uniform(0.3, 2.5),
            "blocked":      False,
            "density":      random.uniform(0.1, 0.75),
            "is_artery":    is_artery,
        }
        self.adjacency[fid].append(tid)

    def _build_edges(self):
        for row in range(self.rows):
            for col in range(self.cols - 1):
                n1 = self.node_id(row, col)
                n2 = self.node_id(row, col + 1)
                artery = self._is_artery_h(row)
                speed  = 80 if artery else 50
                self._add_edge(n1, n2, float(SPACING), speed, artery)
                self._add_edge(n2, n1, float(SPACING), speed, artery)

        for row in range(self.rows - 1):
            for col in range(self.cols):
                n1 = self.node_id(row, col)
                n2 = self.node_id(row + 1, col)
                artery = self._is_artery_v(col)
                speed  = 80 if artery else 50
                self._add_edge(n1, n2, float(SPACING), speed, artery)
                self._add_edge(n2, n1, float(SPACING), speed, artery)

    # ------------------------------------------------------------------ weights
    def get_weight(self, fid: int, tid: int, weather_factor: float = 1.0) -> float:
        """Travel-time weight: distance/speed + queue_delay + signal_delay."""
        e = self.edges.get((fid, tid))
        if not e or e["blocked"]:
            return float("inf")
        speed = max(e["current_speed"] * weather_factor, 1.0)
        return e["distance"] / speed + e["queue_delay"] + e["signal_delay"]

    # ------------------------------------------------------------------ mutation
    def update_density(self, weather_factor: float = 1.0):
        """Random-walk traffic density + recompute current_speed."""
        for e in self.edges.values():
            e["density"] = max(0.05, min(0.99,
                              e["density"] + random.gauss(0, 0.03)))
            congestion = e["density"]
            free_speed  = e["speed_limit"] * weather_factor
            # BPR-style speed-density: speed = free / (1 + α*(density/capacity)^β)
            e["current_speed"] = free_speed / (1.0 + 0.15 * (congestion / 0.7) ** 4)
            e["queue_delay"]   = congestion * 5.0
            e["signal_delay"]  = random.uniform(0.2, 2.0)

    def block_random_edge(self):
        """Randomly block an edge (incident)."""
        eid = random.choice(list(self.edges.keys()))
        self.edges[eid]["blocked"] = True
        return eid

    def unblock_edge(self, eid: tuple):
        if eid in self.edges:
            self.edges[eid]["blocked"] = False

    # ------------------------------------------------------------------ export
    def to_dict(self) -> dict:
        return {
            "rows":  self.rows,
            "cols":  self.cols,
            "spacing": SPACING,
            "nodes": list(self.nodes.values()),
            "edges": [
                {**v, "id": f"{k[0]}-{k[1]}"}
                for k, v in self.edges.items()
            ],
        }

    # ------------------------------------------------------------------ utility
    def random_node(self) -> int:
        return random.choice(list(self.nodes.keys()))

    def distance_between(self, n1: int, n2: int) -> float:
        a, b = self.nodes[n1], self.nodes[n2]
        return math.hypot(a["x"] - b["x"], a["y"] - b["y"])
