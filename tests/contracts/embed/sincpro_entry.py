"""Fixed app entry for the isolated native smoke test."""
from pathlib import Path

from pos import register
from sincpro_mobile_runtime import MobileRuntime


def create(database: str) -> MobileRuntime:
    path = Path(database)
    return MobileRuntime(lambda: register(path, "store", "first", "ana"), dict)
