#!/usr/bin/env python3
"""Независимый эталон T401: наивная проверка достижимости, только стандартная библиотека.

Модель: ребро (task, dependsOn) = «task зависит от dependsOn», направление task -> dependsOn.
Добавляемое ребро (t, d) замыкает цикл  <=>  t == d  либо t достижим из d по существующим рёбрам.
Никакого кода реализации Империума здесь нет.

Использование:
  python3 naive_reach.py small      # пишет small-graphs.json (все графы на A..D)
  python3 naive_reach.py check F    # сверяет решения в graph-acceptance.json (F) с эталоном
"""
import itertools, json, sys
from collections import deque

def closure_naive(edges):
    """Транзитивное замыкание наивной релаксацией до неподвижной точки (для малых графов)."""
    reach = {}
    for t, d in edges:
        reach.setdefault(t, set()).add(d)
    changed = True
    while changed:
        changed = False
        for v in list(reach):
            for w in list(reach[v]):
                extra = reach.get(w, set()) - reach[v]
                if extra:
                    reach[v] |= extra
                    changed = True
    return reach

def closes_cycle_small(existing, edge):
    t, d = edge
    if t == d:
        return True
    return t in closure_naive(existing).get(d, set())

def closes_cycle_bfs(existing, edge):
    """Тот же вопрос обычным обходом в ширину (для больших графов, без рекурсии)."""
    t, d = edge
    if t == d:
        return True
    adj = {}
    for a, b in existing:
        adj.setdefault(a, []).append(b)
    seen = {d}
    q = deque([d])
    while q:
        v = q.popleft()
        for w in adj.get(v, ()):
            if w == t:
                return True
            if w not in seen:
                seen.add(w)
                q.append(w)
    return False

def count_simple_paths(existing, src, dst):
    """Число простых путей src -> dst по существующим рёбрам (перебор; только малые графы)."""
    adj = {}
    for a, b in existing:
        adj.setdefault(a, set()).add(b)
    def go(v, seen):
        if v == dst:
            return 1
        return sum(go(w, seen | {w}) for w in adj.get(v, ()) if w not in seen)
    return go(src, {src})

def has_cycle(edges):
    reach = closure_naive(edges)
    return any(v in r for v, r in reach.items())

def build_small(path="small-graphs.json"):
    names = "ABCD"
    pairs = [(a, b) for a in names for b in names if a != b]          # 12 рёбер, индексы 0..11
    loops = [(a, a) for a in names]                                   # 12..15 — только как новое ребро
    cand = pairs + loops
    rows_acyclic, rows_cyclic = [], []
    for mask in range(1 << len(pairs)):
        existing = [pairs[i] for i in range(len(pairs)) if mask >> i & 1]
        acyc = not has_cycle(existing)
        for ni, e in enumerate(cand):
            verdict = 1 if closes_cycle_small(existing, e) else 0
            npaths = count_simple_paths(existing, e[1], e[0]) if verdict and e[0] != e[1] else (1 if verdict else 0)
            (rows_acyclic if acyc else rows_cyclic).append([mask, ni, verdict, npaths])
    out = {
        "format": "T401 small-graphs v1",
        "direction": "task -> dependsOn; edge [task, dependsOn]; cycle <=> task == dependsOn or task reachable from dependsOn over existing edges",
        "vertices": list(names),
        "edgeIndex": [list(p) for p in cand],
        "existingEdgesOrder": "рёбра существующего графа подаются в порядке возрастания индекса (биты маски 0..11); индексы 12..15 — петли, только как добавляемое ребро",
        "row": "[mask, newEdgeIndex, verdict(0=допустимо,1=dependency_cycle), simplePathCount]; simplePathCount — число простых путей dependsOn⇝task (для петли 1); >1 => путь цикла по контракту не определён однозначно",
        "acyclicExisting": {"count": len(rows_acyclic), "rows": rows_acyclic,
                            "note": "исходный граф ацикличен — инвариант контракта; решение однозначно"},
        "cyclicExisting": {"count": len(rows_cyclic), "rows": rows_cyclic,
                           "note": "исходный граф уже содержит цикл (недостижимо по инварианту); ожидание выведено из определения «цикл через новое ребро»; контракт молчит — см. questions.md Q3"},
    }
    with open(path, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    ok = sum(r[2] == 0 for r in rows_acyclic)
    print("acyclic rows", len(rows_acyclic), "ok", ok, "cycle", len(rows_acyclic) - ok, "| cyclic-existing rows", len(rows_cyclic))

def gen_edges(g):
    n = g["n"]
    ids = [f"{g['prefix']}{i}" for i in range(n + 2)]
    edges = [[ids[i], ids[i + 1]] for i in range(n)]
    if g["order"] == "reverse":
        edges.reverse()
    elif g["order"].startswith("shuffled"):
        import random
        random.Random(g["seed"]).shuffle(edges)
    return ids, edges

def check(path):
    spec = json.load(open(path))
    bad = 0
    for c in spec["cases"]:
        ex = [tuple(e) for e in c["existing"]]
        got = closes_cycle_small(ex, tuple(c["edge"])) if len(ex) < 200 else closes_cycle_bfs(ex, tuple(c["edge"]))
        want = c["expect"]["decision"] == "dependency_cycle"
        if got != want:
            bad += 1
            print("MISMATCH", c["id"], "эталон:", got, "ожидание:", want)
    for g in spec["generated"]:
        ids, edges = gen_edges(g["generator"])
        e = g["edge"]
        edge = (ids[e["task"]], ids[e["dependsOn"]]) if isinstance(e["task"], int) else tuple(e)
        got = closes_cycle_bfs([tuple(x) for x in edges], edge)
        want = g["expect"]["decision"] == "dependency_cycle"
        if got != want:
            bad += 1
            print("MISMATCH", g["id"], got, want)
    print("checked", len(spec["cases"]) + len(spec["generated"]), "mismatches", bad)
    sys.exit(1 if bad else 0)

if __name__ == "__main__":
    if sys.argv[1] == "small":
        build_small()
    elif sys.argv[1] == "check":
        check(sys.argv[2])
