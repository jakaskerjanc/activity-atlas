import math
import warnings

import polyline

# Canonical vocabulary (Strava display names collapse into this set).
CANONICAL = {
    "Run", "Ride", "Hike", "Walk", "WeightTraining", "Workout", "Swim",
    "RockClimbing", "Rowing", "StairStepper", "Badminton", "Volleyball",
    "IceSkate", "Tennis", "WaterSport", "Padel",
}

# Garmin snake typeKeys -> canonical. Unmapped keys title-case + warn.
GARMIN_TYPE_MAP = {
    "running": "Run", "trail_running": "Run", "treadmill_running": "Run",
    "indoor_running": "Run", "track_running": "Run",
    "cycling": "Ride", "road_biking": "Ride", "mountain_biking": "Ride",
    "gravel_cycling": "Ride", "virtual_ride": "Ride", "indoor_cycling": "Ride",
    "hiking": "Hike", "mountaineering": "Hike",
    "walking": "Walk", "casual_walking": "Walk", "speed_walking": "Walk",
    "strength_training": "WeightTraining",
    "indoor_cardio": "Workout", "fitness_equipment": "Workout", "other": "Workout",
    "lap_swimming": "Swim", "open_water_swimming": "Swim",
    "indoor_climbing": "RockClimbing", "rock_climbing": "RockClimbing", "bouldering": "RockClimbing",
    "rock_climb": "RockClimbing",   # Strava's older display name "Rock Climb"
    "indoor_rowing": "Rowing", "rowing": "Rowing",
    "stair_climbing": "StairStepper",
    "badminton": "Badminton", "volleyball": "Volleyball",
    "ice_skating": "IceSkate", "skating_ws": "IceSkate",
    "tennis": "Tennis", "tennis_v2": "Tennis",
    "padel": "Padel", "paddelball": "Padel",   # Garmin's key for padel is "paddelball"
}


def canonical_type(type_raw: str) -> str:
    raw = type_raw.strip()
    pascal = "".join(w.capitalize() for w in raw.replace("-", " ").replace("_", " ").split())
    if pascal in CANONICAL:                       # Strava display names
        return pascal
    key = raw.lower().replace(" ", "_").replace("-", "_")
    if key in GARMIN_TYPE_MAP:                     # Garmin snake keys
        return GARMIN_TYPE_MAP[key]
    warnings.warn(f'Unmapped activity type "{type_raw}" -> "{pascal}". Add it to GARMIN_TYPE_MAP.')
    return pascal


def _farthest(track, i: int, j: int) -> tuple[float, int]:
    """The point strictly between i and j farthest from segment i-j, as
    (distance in m, index), equirectangular; (0.0, -1) if none is off it."""
    a, b = track[i], track[j]
    mx, my = 111320 * math.cos(math.radians(a[0])), 110540
    ax, ay = a[1] * mx, a[0] * my
    dx, dy = b[1] * mx - ax, b[0] * my - ay
    length2 = dx * dx + dy * dy
    still = dx == 0 and dy == 0
    hypot = math.hypot
    dmax, idx = 0.0, -1
    for k in range(i + 1, j):
        lat, lon = track[k]
        px, py = lon * mx, lat * my
        if still:
            d = hypot(px - ax, py - ay)
        else:
            t = ((px - ax) * dx + (py - ay) * dy) / length2
            if t < 0.0:
                t = 0.0
            elif t > 1.0:
                t = 1.0
            d = hypot(px - (ax + t * dx), py - (ay + t * dy))
        if d > dmax:
            dmax, idx = d, k
    return dmax, idx


def simplify(track, tol_m: float = 0.5):
    """Iterative Douglas–Peucker in meters (no recursion-depth risk)."""
    n = len(track)
    if n < 3:
        return list(track)
    keep = [False] * n
    keep[0] = keep[n - 1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        dmax, idx = _farthest(track, i, j)
        if dmax > tol_m and idx != -1:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [track[i] for i in range(n) if keep[i]]


def encode(track) -> str:
    if len(track) < 2:
        return ""
    return polyline.encode([(lat, lon) for lat, lon in track], 5)
