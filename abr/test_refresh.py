import os,sys,unittest
from types import SimpleNamespace
from unittest.mock import Mock,patch
import importlib.util
from pathlib import Path

def load():
    spec=importlib.util.spec_from_file_location('controller',Path(__file__).with_name('refresh.py'))
    mod=importlib.util.module_from_spec(spec)
    with patch.dict(os.environ, GOOGLE_CLOUD_PROJECT='example', REGION='test'),patch.dict(sys.modules,{'cloud':Mock()}),patch('google.auth.default',return_value=(Mock(),None)):
        spec.loader.exec_module(mod)
    return mod

def release(id,created,located):
    return dict(id=id,created=created,build='build',counts={kind:dict(rows=1000,located=1000,missing=0,expired=0)
        for kind in ['town','block','residence','parcel']},shards=[dict(kind='parcel',code='312011',located=located),dict(kind='parcel',code='312029',located=999)])

class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.mod=load()
        self.mod.bucket.get_blob.return_value=SimpleNamespace(generation=7)
        self.old=release('old','2026-01-01',1)
        self.new=release('new','2026-02-01',1)
        self.mod.read.side_effect=[dict(id='old'),self.old,self.new,dict(counts=self.new['counts'])]
    def run_update(self):
        with patch.dict(os.environ,{'CANDIDATE':'new'}):self.mod.main()
    def test_lost_city(self):
        self.new['shards'][0]['located']=0
        with self.assertRaises(ValueError):self.run_update()
        self.mod.put.assert_not_called()
    def test_stale(self):
        self.new['created']='2025-01-01'
        with self.assertRaises(ValueError):self.run_update()
        self.mod.put.assert_not_called()
    def test_conditional_update(self):
        self.run_update()
        self.mod.put.assert_called_once_with('current.json',dict(id='new',previous='old'),if_generation_match=7)
