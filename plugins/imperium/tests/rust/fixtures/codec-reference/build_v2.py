"""Проверка двух исходных файлов T532. Сохраняет только таблицу исходов."""
import json, sys, collections
from pathlib import Path
from corpuslib import input_bytes
from refparse import parse

rows=[]
for file,count in [('codec-corpus.json',477),('codec-extra.json',152)]:
    cases=json.loads((Path(sys.argv[1])/file).read_text())['cases']
    assert len(cases)==count
    stats=collections.Counter()
    for c in cases:
        e=c['expect']
        r=parse(input_bytes(c['input']))
        status=e['result']
        if status=='reject' and 'offset' not in e: status='partial'
        stats[status]+=1
        if status=='accept':
            assert r['status']=='ok' and r['output']==input_bytes(e['output']), c['id']
        elif status in ('reject','partial'):
            assert r['code']==e['category'] and ('offset' not in e or r['offset']==e['offset']), (c['id'],e,r)
        if 'ambiguity' in c:
            assert dict(category=r.get('code','ok'),offset=r.get('offset')) in c['ambiguity']['candidates'], (c['id'],c['ambiguity'],str(r)[:100])
        rows.append([c['id'],status,r.get('code','ok'),r.get('offset'),c.get('ambiguity',{}).get('ids')])
    print(file,stats,flush=True)
Path('results.json').write_text(json.dumps(rows,indent=1))
