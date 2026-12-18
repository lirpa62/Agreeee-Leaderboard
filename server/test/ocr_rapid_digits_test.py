"""Numeric-only RapidOCR must agree across polarities without a submitted time hint."""
import os,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image,ImageOps
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src'))
import nowloading_digits as digits

class RapidDigitsRegression(unittest.TestCase):
    def read(self,rows):
        image=Image.new('L',(120,30),0)
        with patch.dict(os.environ,{'NOWLOADING_RAPID_DIGITS':'1'}),patch.object(digits,'engine',return_value=lambda images:(rows,0.01)):
            return digits.read_time(image)

    def test_agreement_needs_two_full_high_confidence_times(self):
        result=self.read([('7:23:21',.995),('7:23:21',.994)])
        self.assertEqual(result['seconds'],26601);self.assertEqual(result['source'],'rapidocr')
        self.assertEqual(result['passes'],2);self.assertEqual(result['confidence'],99.4)
        for rows in [[('7:23:21',.995)], [('7:23:21',.979),('7:23:21',.999)], [('prefix 7:23:21',.999),('7:23:21',.999)], [('7:63:21',.999),('7:63:21',.999)], [('0:00:00',.999),('0:00:00',.999)], [('7:23:21',float('nan')),('7:23:21',.999)]]:
            with self.subTest(rows=rows):self.assertIsNone(self.read(rows))

    def test_conflicting_polarities_are_not_resolved_using_the_submission(self):
        self.assertEqual(self.read([('2:17:31',.999),('2:17:51',.999)]),{'ambiguous':True})

    def test_disabled_engine_is_never_loaded(self):
        with patch.dict(os.environ,{'NOWLOADING_RAPID_DIGITS':'0'}),patch.object(digits,'engine') as engine:
            self.assertIsNone(digits.read_time(Image.new('L',(20,10))));engine.assert_not_called()

    def test_missing_optional_engine_is_not_treated_as_positive_evidence(self):
        with patch.dict(os.environ,{'NOWLOADING_RAPID_DIGITS':'1'}),patch.object(digits,'engine',side_effect=ImportError):
            self.assertIsNone(digits.read_time(Image.new('L',(20,10))))

    def test_real_compressed_numeric_crops(self):
        try:import rapidocr_onnxruntime
        except ImportError:self.skipTest('Optional recognition model is not installed')
        root=Path(__file__).with_name('fixtures')/'nowloading'
        with patch.dict(os.environ,{'NOWLOADING_RAPID_DIGITS':'1'}):
            for name,seconds in [('digits-72321.png',26601),('digits-21731.png',8251)]:
                with self.subTest(name=name),Image.open(root/name) as image:
                    result=digits.read_time(ImageOps.invert(image))
                    self.assertIsNotNone(result);self.assertEqual(result['seconds'],seconds)
                    self.assertGreaterEqual(result['confidence'],98)

    def test_heldout_pixel_font_readings_are_correct_or_deferred(self):
        try:import rapidocr_onnxruntime
        except ImportError:self.skipTest('Optional recognition model is not installed')
        root=Path(__file__).with_name('fixtures')/'nowloading'
        samples=[('time-54834.png',(91,121),20914),('time-23215.png',(93,122),9135),('time-32432-scrolled.png',(82,110),12272),('time-71228.png',(83,112),25948),('time-80001.png',(87,116),28801),('time-70331.png',(69,92),25411),('time-21710.png',(94,122),8230)]
        with patch.dict(os.environ,{'NOWLOADING_RAPID_DIGITS':'1'}):
            for name,(top,bottom),seconds in samples:
                with self.subTest(name=name),Image.open(root/name) as image:
                    crop=image.convert('L').crop((0,top,image.width,bottom))
                    box=crop.point(lambda value:255 if value>150 else 0).getbbox()
                    result=digits.read_time(crop.crop(box))
                    if result and not result.get('ambiguous'):
                        self.assertEqual(result['seconds'],seconds)
                        self.assertGreaterEqual(result['confidence'],98)
                    if name=='time-32432-scrolled.png':self.assertIsNone(result,'ambiguous scrolling 3/5 remains deferred')

if __name__=='__main__':unittest.main()
