"""Запуск исходных проверок T642 в отдельном временном каталоге."""
import os, sys, json, runpy, tempfile
from pathlib import Path
from collections import Counter

here = Path(__file__).resolve().parent
sys.path.insert(0,str(here))
root = here.parent
if not __debug__:
    raise RuntimeError("Нужны включённые assert")

def clean(obj):
    assert not {'ambiguity','alt_categories','expect_v1'} & obj.keys()
    return obj

def compare(case, actual):
    e = case['expect']
    expected = ('ok',None) if e['result']=='accept' else (e['category'],e['offset'])
    assert expected == actual, (case['id'],expected,actual)

def verify():
    cases = {}
    for name,count in [('codec-corpus',477),('codec-extra',152)]:
        doc = json.loads((root/(name+'.json')).read_text(),object_hook=clean)
        assert doc['format']=='imperium-codec-corpus/2' and len(doc['cases'])==count
        assert doc['summary']==Counter(c['expect']['result'] for c in doc['cases'])
        for c in doc['cases']:
            e = c['expect']
            if e['result']=='reject':
                assert type(e['offset']) is int and e['offset']>=0
            else:
                assert e['result']=='accept' and 'output' in e
                assert 'category' not in e and 'offset' not in e
            assert c['id'] not in cases
            cases[c['id']] = c
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)/'run'
        work.mkdir()
        old = Path.cwd()
        try:
            os.chdir(work)
            runpy.run_path(str(here/'test_literals.py'))
            sys.argv = ['build_v2.py',str(root)]
            runpy.run_path(str(here/'build_v2.py'))
            rows = json.loads(Path('results.json').read_text())
        finally:
            os.chdir(old)
    assert len(rows)==len(cases)
    outcomes = {k:(code,pos) for k,_,code,pos,_ in rows}
    for k,c in cases.items():
        compare(c,outcomes[k])
    for k,pos in [('x-tok-03',1999999),('x-tok-04',1999999),('x-tok-08',2999998)]:
        assert outcomes[k]==('size_limit',pos)
        print(k,*outcomes[k])
    print('OK',len(cases))

if __name__=='__main__':
    verify()
