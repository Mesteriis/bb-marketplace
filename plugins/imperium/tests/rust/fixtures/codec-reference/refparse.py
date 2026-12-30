#!/usr/bin/env python3
"""Эталонный разборщик по тексту ADR-0013 §3а (41f349180, T642)."""
import re, sys

MAX_INPUT = 16 * 1024 * 1024
MAX_DEPTH = 64
MAX_INT = b"9007199254740991"
MAX_TOKENS = 1_000_000
WS = b' \t\n\r'
HEX = b'0123456789abcdefABCDEF'

class Err(Exception):
    def __init__(self, code, off):
        self.code, self.off = code, off

_WSRE = re.compile(rb'[ \t\n\r]*')
_STRSTOP = re.compile(rb'[\x00-\x1f"\\]')
_NUMRUN = re.compile(rb'[+\-]?(?:[0-9.eE]|(?<=[eE])[+\-])*')
_LETRUN = re.compile(rb'[A-Za-z]*')
_INTRE = re.compile(rb'-?(0|[1-9][0-9]*)\Z')
SIMPLE = {ord('"'): '"', ord('\\'): '\\', ord('/'): '/', ord('b'): '\b', ord('f'): '\f',
          ord('n'): '\n', ord('r'): '\r', ord('t'): '\t'}


class Parser:
    def __init__(self, data):
        self.d = data
        self.n = len(data)
        self.tokens = 0

    # --- токены ---
    def tok(self, p):
        self.tokens += 1
        if self.tokens > MAX_TOKENS:
            raise Err('size_limit', p)

    def ws(self, p):
        return _WSRE.match(self.d, p).end()

    def eof(self, opener):
        raise Err('syntax', self.n)

    # --- значение ---
    def value(self, p, depth, opener):
        d = self.d
        p = self.ws(p)
        if p >= self.n:
            self.eof(opener)
        c = d[p]
        if c == 0x7B or c == 0x5B:
            return self.container(p, depth)
        if c == 0x22:
            self.tok(p)
            s, e = self.string(p)
            return s, e
        if c in b'-+.0123456789':
            self.tok(p)
            return self.number(p)
        if 65 <= c <= 90 or 97 <= c <= 122:
            self.tok(p)
            return self.literal(p)
        if c == 0x2C:
            raise Err('trailing_comma', p)       # правило 4
        if c == 0x2F:
            raise Err('comment', p)
        raise Err('syntax', p)                    # правила 2, 6, G1

    def literal(self, p):
        m = _LETRUN.match(self.d, p)
        w = m.group()
        if w == b'true':
            return True, m.end()
        if w == b'false':
            return False, m.end()
        if w == b'null':
            return None, m.end()
        raise Err('literal', p)

    def number(self, p):
        d = self.d
        if d[p] == 0x2D and p + 1 < self.n:
            c1 = d[p + 1]
            if 65 <= c1 <= 90 or 97 <= c1 <= 122:
                raise Err('literal', p)           # правило 1: «-» перед буквой
        m = _NUMRUN.match(d, p)
        run = m.group()
        end = m.end()
        if not _INTRE.match(run) or run == b'-0':
            raise Err('number_format', p)
        digits = run.lstrip(b'-')
        if len(digits) > 16 or (len(digits) == 16 and digits > MAX_INT):
            raise Err('number_range', p)
        return int(run), end

    def string(self, p):
        d = self.d
        i = p + 1
        out = []
        while True:
            m = _STRSTOP.search(d, i)
            if m is None:
                raise Err('syntax', self.n)
            j = m.start()
            if j > i:
                out.append(d[i:j].decode('utf-8'))
            c = d[j]
            if c == 0x22:
                return ''.join(out), j + 1
            if c != 0x5C:
                raise Err('control_char', j)
            if j + 1 >= self.n:
                raise Err('bad_escape', j)
            e = d[j + 1]
            if e in SIMPLE:
                out.append(SIMPLE[e]); i = j + 2; continue
            if e != 0x75:
                raise Err('bad_escape', j)
            h = d[j + 2:j + 6]
            if len(h) != 4 or any(x not in HEX for x in h):
                raise Err('bad_escape', j)
            cp = int(h, 16)
            if 0xD800 <= cp <= 0xDBFF:
                if d[j + 6:j + 8] == b'\\u':
                    h2 = d[j + 8:j + 12]
                    if len(h2) == 4 and all(x in HEX for x in h2):
                        lo = int(h2, 16)
                        if 0xDC00 <= lo <= 0xDFFF:
                            out.append(chr(0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00)))
                            i = j + 12
                            continue
                        raise Err('lone_surrogate', j)
                raise Err('lone_surrogate', j)
            if 0xDC00 <= cp <= 0xDFFF:
                raise Err('lone_surrogate', j)
            out.append(chr(cp)); i = j + 6

    def closer_after_comma(self, p, comma, want):
        """p — первый непробельный байт после запятой; возвращает True, если это закрывающая парная скобка."""
        c = self.d[p]
        if c == want:
            raise Err('trailing_comma', comma)
        if c in b'}]':
            raise Err('syntax', p)

    def container(self, p, depth):
        d = self.d
        if depth + 1 > MAX_DEPTH:
            raise Err('depth', p)
        self.tok(p)
        isobj = d[p] == 0x7B
        close = 0x7D if isobj else 0x5D
        q = self.ws(p + 1)
        if q >= self.n:
            self.eof(p)
        if d[q] == close:
            return ({} if isobj else []), q + 1
        res = {} if isobj else []
        while True:
            if isobj:
                if q >= self.n:
                    self.eof(p)
                c = d[q]
                if c == 0x2C:
                    raise Err('trailing_comma', q)
                if c != 0x22:
                    if c == 0x2F:
                        raise Err('comment', q)
                    raise Err('syntax', q)        # правило 3
                self.tok(q)
                k, q2 = self.string(q)
                if k in res:
                    raise Err('duplicate_key', q)
                q2 = self.ws(q2)
                if q2 >= self.n:
                    self.eof(p)
                if d[q2] != 0x3A:
                    if d[q2] == 0x2F:
                        raise Err('comment', q2)
                    raise Err('syntax', q2)       # G1
                v, q = self.value(q2 + 1, depth + 1, p)
                res[k] = v
            else:
                v, q = self.value(q, depth + 1, p)
                res.append(v)
            q = self.ws(q)
            if q >= self.n:
                self.eof(p)
            c = d[q]
            if c == close:
                return res, q + 1
            if c == 0x2C:
                comma = q
                q = self.ws(q + 1)
                if q >= self.n:
                    self.eof(p)
                self.closer_after_comma(q, comma, close)
                continue
            if c == 0x2F:
                raise Err('comment', q)
            if c in b'}]':
                raise Err('syntax', q)            # непарная скобка вместо запятой — G1
            raise Err('syntax', q)                # правило 1 (новое значение вместо «,»)


def canon(v, out):
    if v is True: out.append('true')
    elif v is False: out.append('false')
    elif v is None: out.append('null')
    elif isinstance(v, int): out.append(str(v))
    elif isinstance(v, str): out.append(canon_str(v))
    elif isinstance(v, list):
        out.append('[')
        for i, x in enumerate(v):
            if i: out.append(',')
            canon(x, out)
        out.append(']')
    else:
        out.append('{')
        for i, k in enumerate(sorted(v, key=lambda s: s.encode('utf-16-be', 'surrogatepass'))):
            if i: out.append(',')
            out.append(canon_str(k)); out.append(':'); canon(v[k], out)
        out.append('}')

_ESC = {'"': '\\"', '\\': '\\\\', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r'}
_NEEDESC = re.compile(r'["\\\x00-\x1f]')

def canon_str(s):
    return '"' + _NEEDESC.sub(lambda m: _ESC.get(m.group(), '\\u%04x' % ord(m.group())), s) + '"'


def _run(data):
    n = len(data)
    # 1. размер
    if n > MAX_INPUT:
        raise Err('size_limit', 0)
    # 2. пусто / только пробелы
    if _WSRE.match(data, 0).end() == n:
        raise Err('empty', 0)
    # 3. UTF-8 всего входа
    try:
        data.decode('utf-8')
    except UnicodeDecodeError as e:
        raise Err('invalid_utf8', e.start)
    # 4. BOM в начале
    if data[:3] == b'\xef\xbb\xbf':
        raise Err('bom', 0)
    # 5. один проход
    P = Parser(data)
    v, q = P.value(0, 0, 0)
    q = P.ws(q)
    if q < n:
        raise Err('comment' if data[q] == 0x2F else 'trailing_data', q)
    out = []
    canon(v, out)
    ob = ''.join(out).encode('utf-8')
    return ob


def parse(data: bytes):
    try:
        return {'status': 'ok', 'output': _run(data)}
    except Err as e:
        return {'status': 'err', 'code': e.code, 'offset': e.off}


if __name__ == '__main__':
    data = sys.stdin.buffer.read() if len(sys.argv) < 2 else open(sys.argv[1], 'rb').read()
    print(parse(data))
