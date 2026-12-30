"""Полнота таблицы D210 и независимые контрольные переходы. Запуск python3 -B."""
from pathlib import Path
import sys

DOC = Path(__file__).resolve().parents[1] / "architecture" / "stop-obligation.md"
STATES = "O N Z Ws Wc Ps Pc Ks Kc Is Ic Ds Dc Us Uc Fs Fc Xs Xc Vs Vc".split()
EVENTS = """request_wait request_bound cancel_empty cancel_wait cancel_bound repeat
bind replace same claim send done failed uncertain retry exhausted cancel_send
proof stopping stale null_ack restart_local restart_remote sweep invalid finish
lost reconcile_done reconcile_failed reconcile_cancel reconcile_retry rollback""".split()
# Контрольные значения не выводятся из таблицы.
CHECKS = {
    "cancel_bound": {"O": "Pc", "Xs": "Pc", "Fs": "Pc", "Ds": "Dc", "Us": "Uc", "Vs": "Vc"},
    "replace": {"Pc": "Pc", "Kc": "Pc", "Ic": "Pc", "Vc": "Pc", "Vs": "Ps"},
    "restart_local": {"Ic": "Pc", "Kc": "Pc", "Vc": "Vc"},
    "restart_remote": {"Ic": "Uc", "Kc": "Uc", "Vc": "Vc"},
    "proof": {"Pc": "R", "Ic": "Vc", "Uc": "Vc", "Vc": "R"},
    "send": {"Pc": "R", "Kc": "Ic", "Ic": "R"},
    "sweep": {"Fc": "Fc", "Xc": "Xc", "Dc": "Dc", "Uc": "Uc"},
}


def validate(source):
    rows = [[v.strip() for v in line.strip("|").split("|")]
            for line in source.splitlines() if line.startswith("|")]
    if len(rows) != len(EVENTS) + 2 or rows[0] != ["event", *STATES]:
        return ["размер или заголовок"]
    errors = []
    for name, row in zip(EVENTS, rows[2:]):
        if len(row) != len(STATES) + 1 or row[0] != name:
            errors.append(f"{name}: имя или ширина")
            continue
        for state, target in zip(STATES, row[1:]):
            if target not in STATES + ["R"]:
                errors.append(f"{name}/{state}: неизвестный исход {target!r}")
            expected = CHECKS.get(name, {}).get(state)
            if name in {"stale", "null_ack", "repeat", "rollback"}:
                expected = "R"
            if expected and expected != target:
                errors.append(f"{name}/{state}: требуется {expected}")
    return errors


if __name__ == "__main__":
    issues = validate(DOC.read_text())
    for issue in issues:
        print(issue)
    print("states", len(STATES), "events", len(EVENTS), "cells", len(EVENTS)*len(STATES), "errors", len(issues))
    sys.exit(bool(issues))
