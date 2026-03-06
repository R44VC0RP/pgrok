from __future__ import annotations

from dataclasses import dataclass
from time import time

from .models import ConnectionStatsModel


@dataclass(slots=True)
class TimingEntry:
    ts: float
    ms: float


class StatsTracker:
    def __init__(self) -> None:
        self._durations: list[TimingEntry] = []
        self._in_flight = 0
        self._total = 0

    def record_request(self, duration_ms: float) -> None:
        self._total += 1
        self._durations.append(TimingEntry(ts=time(), ms=duration_ms))
        self._prune()

    def request_start(self) -> callable:
        self._in_flight += 1

        def finish() -> None:
            self._in_flight = max(0, self._in_flight - 1)

        return finish

    def snapshot(self) -> ConnectionStatsModel:
        self._prune()
        now = time()
        last_1m = [entry for entry in self._durations if entry.ts > now - 60]
        last_5m = self._durations
        sorted_entries = sorted(self._durations, key=lambda entry: entry.ms)
        p50 = sorted_entries[int(len(sorted_entries) * 0.5)].ms if sorted_entries else 0.0
        p90 = sorted_entries[int(len(sorted_entries) * 0.9)].ms if sorted_entries else 0.0

        return ConnectionStatsModel(
            totalRequests=self._total,
            openConnections=self._in_flight,
            rate1m=(len(last_1m) / 60.0) if last_1m else 0.0,
            rate5m=(len(last_5m) / 300.0) if last_5m else 0.0,
            p50Ms=round(p50, 2),
            p90Ms=round(p90, 2),
        )

    def _prune(self) -> None:
        cutoff = time() - 5 * 60
        self._durations = [entry for entry in self._durations if entry.ts > cutoff]
