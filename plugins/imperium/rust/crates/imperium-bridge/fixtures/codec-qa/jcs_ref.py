#!/usr/bin/env python3
"""Эталон кодека JSON слоя связи с ядром (ADR-0013 §3, §3а).

Только стандартная библиотека. Грамматика взята из ADR, не из кода кодека.
  decode(data: bytes) -> ("ok", canonical_bytes) | ("err", category)
Режим CLI: читает байты из stdin, печатает канонический вывод или "ERR <category>".

Допущения по местам, где ADR молчит (см. questions.md): верхний уровень любого вида
принимается (Q1); пробелы вокруг значения принимаются (Q2); глубина считает
вложенность контейнеров, предел 64 включительно (Q3).
"""
import json
import re
import sys

LIMIT = 16 * 1024 * 1024
MAX_DEPTH = 64
MAX_INT = 2**53 - 1
INT_RE = re.compile(r"-?(0|[1-9][0-9]*)\Z")


class CodecError(Exception):
    def __init__(self, category):
        super().__init__(category)
        self.category = category


def _parse_int(text):
    if not INT_RE.match(text) or text == "-0":
        raise CodecError("number_format")
    digits = text.lstrip("-")
    if len(digits) > 16 or abs(int(digits)) > MAX_INT:
        raise CodecError("number_range")
    return int(text)


def _parse_float(text):  # дробь или порядок: в грамматике ABI их нет
    raise CodecError("number_format")


def _parse_constant(text):  # NaN, Infinity, -Infinity
    raise CodecError("literal")


def _pairs(pairs):
    seen = {}
    for k, v in pairs:
        if k in seen:
            raise CodecError("duplicate_key")
        seen[k] = v
    return seen


def _has_surrogate(s):
    return any(0xD800 <= ord(c) <= 0xDFFF for c in s)


def _walk(v):
    if isinstance(v, dict):
        for k, x in v.items():
            if _has_surrogate(k):
                raise CodecError("lone_surrogate")
            _walk(x)
    elif isinstance(v, list):
        for x in v:
            _walk(x)
    elif isinstance(v, str) and _has_surrogate(v):
        raise CodecError("lone_surrogate")


def _max_depth(text):
    depth = best = 0
    in_str = esc = False
    for c in text:
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c in "[{":
            depth += 1
            best = max(best, depth)
        elif c in "]}":
            depth -= 1
    return best


def _string(s):
    out = ['"']
    for c in s:
        o = ord(c)
        if c == '"':
            out.append('\\"')
        elif c == "\\":
            out.append("\\\\")
        elif c == "\b":
            out.append("\\b")
        elif c == "\f":
            out.append("\\f")
        elif c == "\n":
            out.append("\\n")
        elif c == "\r":
            out.append("\\r")
        elif c == "\t":
            out.append("\\t")
        elif o < 0x20:
            out.append("\\u%04x" % o)
        else:
            out.append(c)
    out.append('"')
    return "".join(out)


def _key(k):
    return k.encode("utf-16-be")  # порядок кодовых единиц UTF-16 (RFC 8785 §3.2.3)


def serialize(v):
    """Каноническая JCS-сериализация значений грамматики ABI -> str."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, str):
        return _string(v)
    if isinstance(v, list):
        return "[" + ",".join(serialize(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(_string(k) + ":" + serialize(v[k]) for k in sorted(v, key=_key)) + "}"
    raise TypeError(type(v))


def canonical_bytes(v):
    return serialize(v).encode("utf-8")


def _classify(e):
    m = e.msg
    if "control character" in m:
        return "control_char"
    if "escape" in m:
        return "bad_escape"
    if "Extra data" in m:
        return "trailing_data"
    return "syntax"


def decode(data):
    if len(data) > LIMIT:
        return ("err", "size_limit")
    if data.startswith(b"\xef\xbb\xbf"):
        return ("err", "bom")
    try:
        text = data.decode("utf-8")  # строгий: отвергает overlong, суррогаты, > U+10FFFF
    except UnicodeDecodeError:
        return ("err", "invalid_utf8")
    if text.strip(" \t\n\r") == "":
        return ("err", "empty")
    if _max_depth(text) > MAX_DEPTH:
        return ("err", "depth")
    try:
        v = json.loads(text, object_pairs_hook=_pairs, parse_int=_parse_int,
                       parse_float=_parse_float, parse_constant=_parse_constant)
        _walk(v)
    except CodecError as e:
        return ("err", e.category)
    except json.JSONDecodeError as e:
        return ("err", _classify(e))
    except RecursionError:
        return ("err", "depth")
    return ("ok", canonical_bytes(v))


if __name__ == "__main__":
    st, res = decode(sys.stdin.buffer.read())
    if st == "ok":
        sys.stdout.buffer.write(res)
    else:
        print("ERR " + res)
        sys.exit(1)
