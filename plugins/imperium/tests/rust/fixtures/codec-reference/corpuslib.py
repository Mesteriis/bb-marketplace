import json
def part_bytes(p):
    if 'repeat' in p:
        r = p['repeat']; unit = part_bytes(r)
        return unit * r['count']
    if 'text' in p: return p['text'].encode('utf-8', 'surrogatepass')
    if 'hex' in p: return bytes.fromhex(p['hex'])
    raise ValueError(p)
def input_bytes(i):
    if 'text' in i: return i['text'].encode('utf-8', 'surrogatepass')
    if 'hex' in i: return bytes.fromhex(i['hex'])
    if 'gen' in i: return b''.join(part_bytes(p) for p in i['gen'])
    raise ValueError(i)
