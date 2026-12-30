"""Нагрузочная проба правила регрессии. На выходе — сырые серии для Rust."""
from decimal import Decimal
import json
import os
import signal
import random
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SOURCE = r"""
#include <stdint.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    uint64_t count = strtoull(argv[1], NULL, 10);
    volatile uint64_t value = 1;
    for (uint64_t i = 0; i < count; ++i) {
        value = (value * 1664525 + 1013904223) ^ i;
    }
    return value == 0;
}
"""


def sample(worker, count, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("Истёк десятиминутный предел нагрузки")
    begin = time.monotonic_ns()
    subprocess.run([worker, str(count)], check=True, timeout=min(remaining, 6))
    return (time.monotonic_ns() - begin + 999) // 1000


def series(worker, count, percent, deadline):
    candidate = count * percent // 100
    # Первый прогон каждой стороны — прогрев.
    sample(worker, count, deadline)
    sample(worker, candidate, deadline)
    pairs = [(sample(worker, count, deadline), sample(worker, candidate, deadline)) for _ in range(6)]
    return {"base": [a for a, _ in pairs], "candidate": [b for _, b in pairs]}


def main(output, prior_seconds):
    with tempfile.TemporaryDirectory(prefix="imperium-perf-probe-") as directory:
        path = Path(directory)
        (path / "work.c").write_text(SOURCE, encoding="utf-8")
        worker = str(path / "work")
        subprocess.run(["cc", "-O2", str(path / "work.c"), "-o", worker], check=True)
        started = time.monotonic()
        deadline = started + 580 - prior_seconds
        load = [subprocess.Popen([worker, "18446744073709551615"]) for _ in range(2)]
        try:
            calibration_size = 100_000_000 if prior_seconds else 40_000_000
            if prior_seconds:
                for _ in range(4):
                    sample(worker, calibration_size, deadline)
            calibration = statistics.median(sample(worker, calibration_size, deadline) for _ in range(5))
            count = int(calibration_size * 300_000 / calibration)
            # Уточняющая проба имеет заранее заданный сокращённый размер.
            jobs = [100] * 5 + [150] * 8 + [200] * 8 if prior_seconds else [100] * 25 + [150] * 10 + [200] * 10
            random.Random(301718).shuffle(jobs)
            pairs = []
            for percent in jobs:
                pairs.append({
                    "percent": percent,
                    "series": [series(worker, count, percent, deadline) for _ in range(2)],
                })
                Path(output).write_text(json.dumps({
                    "seconds": round(time.monotonic() - started, 2),
                    "prior_seconds": prior_seconds,
                    "iterations": count,
                    "pairs": pairs,
                }), encoding="utf-8")
        finally:
            for process in load:
                process.terminate()
            for process in load:
                process.wait(timeout=5)

CPU_WORK = """
worker=$1
count=$2
"$worker" "$count" & first=$!
"$worker" "$count" & second=$!
"$worker" "$count" & third=$!
wait "$first" || exit
wait "$second" || exit
wait "$third"
"""


def cpu_sample(worker, count, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("Истёк восьмиминутный предел пробы")
    started = time.monotonic_ns()
    proc = subprocess.Popen(
        ["/usr/bin/time", "-p", "/bin/sh", "-c", CPU_WORK, "probe", worker, str(count)],
        start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
        env={**os.environ, "LC_ALL": "C"},
    )
    try:
        _, stderr = proc.communicate(timeout=min(remaining, 6))
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait()
        raise
    elapsed = (time.monotonic_ns() - started + 999) // 1000
    if proc.returncode != 0:
        raise ValueError(f"Сценарий прерван с кодом {proc.returncode}")
    fields = dict(line.split() for line in stderr.decode("ascii").strip().splitlines())
    if set(fields) != {"real", "user", "sys"}:
        raise ValueError("Не получены отдельные показатели time")
    cpu = int((Decimal(fields["user"]) + Decimal(fields["sys"])) * 1_000_000)
    return {"cpu": cpu, "wall": elapsed}


def cpu_series(worker, count, percent, deadline, reverse):
    counts = {"base": count, "candidate": count * percent // 100}
    order = ("candidate", "base") if reverse else ("base", "candidate")
    results = {"base": [], "candidate": []}
    for side in order:
        cpu_sample(worker, counts[side], deadline)
    for _ in range(6):
        for side in order:
            results[side].append(cpu_sample(worker, counts[side], deadline))
    return results


def cpu_probe(output):
    with tempfile.TemporaryDirectory(prefix="imperium-perf-cpu-probe-") as directory:
        root = Path(directory)
        (root / "work.c").write_text(SOURCE, encoding="utf-8")
        worker = str(root / "work")
        subprocess.run(["cc", "-O2", str(root / "work.c"), "-o", worker], check=True)
        started = time.monotonic()
        deadline = started + 470
        groups = {}
        payload = {"calibration_cpu_us": [], "count_per_child": 0, "groups": groups}
        destination = Path(output)

        def save():
            payload["seconds"] = round(time.monotonic() - started, 2)
            temporary = destination.with_suffix(".tmp")
            temporary.write_text(json.dumps(payload), encoding="utf-8")
            temporary.replace(destination)

        load = [subprocess.Popen([worker, "18446744073709551615"]) for _ in range(2)]
        try:
            calibration_units = 40_000_000
            for _ in range(3):
                cpu_sample(worker, calibration_units, deadline)
            calibration = [cpu_sample(worker, calibration_units, deadline)["cpu"] for _ in range(5)]
            count = int(calibration_units * 400_000 / statistics.median(calibration))
            payload.update(calibration_cpu_us=calibration, count_per_child=count)
            for name, same in [("loaded", 40), ("idle", 10)]:
                if name == "idle":
                    for process in load:
                        process.terminate()
                    for process in load:
                        process.wait(timeout=5)
                before = time.monotonic()
                pairs = []
                groups[name] = {"pairs": pairs, "seconds": 0}
                jobs = [100] * same + [150] * 10 + [200] * 10
                random.Random(301719).shuffle(jobs)
                for percent in jobs:
                    pairs.append({"percent": percent, "series": [
                        cpu_series(worker, count, percent, deadline, reverse=False),
                        cpu_series(worker, count, percent, deadline, reverse=True),
                    ]})
                    groups[name]["seconds"] = round(time.monotonic() - before, 2)
                    save()
        finally:
            for process in load:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)
            save()


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[2] == "--cpu":
        cpu_probe(sys.argv[1])
    else:
        main(sys.argv[1], float(sys.argv[2]) if len(sys.argv) > 2 else 0)
