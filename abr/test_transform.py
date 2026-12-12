import io, unittest, zipfile
from transform import combine,pack

def zipped(csv):
    buf=io.BytesIO()
    with zipfile.ZipFile(buf,'w') as archive:archive.writestr('test.csv',csv)
    return buf.getvalue()

master=zipped('lg_code,machiaza_id,prc_id,prc_num1,prc_num2,prc_num3,ablt_date,oaza_cho,chome,koaza\n'
              '112011,0040000,1,1,6,,,連雀町,,\n112011,0040000,2,2,,,,連雀町,,\n'
              '112011,0040000,3,3,,,2020-01-01,連雀町,,\n')
points=zipped('lg_code,machiaza_id,prc_id,rep_lat,rep_lon,rep_srid\n'
              '112011,0040000,1,35,139,EPSG:6668\n112011,0040000,1,35,139,EPSG:6668\n'
              '112011,0040000,2,35,139,EPSG:6668\n112011,0040000,2,36,139,EPSG:6668\n'
              '112011,0040000,3,35,139,EPSG:6668\n')

class TransformTests(unittest.TestCase):
    def test_conflicts_and_duplicates(self):
        frame,qa=combine('parcel','112011',master,points)
        self.assertEqual((qa['rows'],qa['expired'],qa['located'],qa['missing'],qa['unmatched_positions']),(3,1,1,1,1))
        self.assertEqual(frame['num'].to_list(),['1-6','2'])
        self.assertEqual(frame['lat'].to_list(),[35,None])
        self.assertEqual(pack(frame)[1]['count'],2)

    def test_one_sided_sources(self):
        self.assertEqual(combine('parcel','112011',None,points)[1]['unmatched_positions'],5)
        self.assertEqual(combine('parcel','112011',master,None)[1]['missing'],2)

    def test_mismatched_code(self):
        with self.assertRaises(ValueError):combine('parcel','112012',master,points)
