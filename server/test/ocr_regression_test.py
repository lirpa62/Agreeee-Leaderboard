"""Regression crops contain game UI only, without broadcaster portraits or chat."""
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch
from PIL import Image, ImageDraw
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'src'))
import nowloading_ocr as ocr
from nowloading_badges import match_badges
FIXTURES=Path(__file__).with_name('fixtures')/'nowloading'

class OCRRegression(unittest.TestCase):
    def frame(self,root,time=None,badge=None,title=True,remove_label=False):
        image=Image.new('RGB',(1600,900),'black')
        ImageDraw.Draw(image).rectangle((120,35,1480,72),fill='#000080')
        if title:
            with Image.open(FIXTURES/'game-title.png') as crop: image.paste(crop,(120,36))
        if time:
            with Image.open(FIXTURES/time) as crop: image.paste(crop,(780,410))
        if remove_label: ImageDraw.Draw(image).rectangle((780,410,1140,475),fill='black')
        if badge:
            with Image.open(FIXTURES/badge) as crop: image.paste(crop,(1285,100))
        file=Path(root)/'frame.png';image.save(file);return file

    def test_title_uses_near_complete_name_and_version_when_partly_occluded(self):
        row=lambda text,confidence=80:{'text':text,'confidence':confidence,'x':.08}
        self.assertTrue(ocr.game_title([row('FINAL TALES QUEST ver1.0.0')]))
        self.assertTrue(ocr.game_title([row('FINAM@ALES QUEST ver1.0.0')]))
        for text in ['TALES QUEST ver1.0.0','OTHER GAME ver1.0.0','FINAMMPALES QUEST ver1.0.0','FINAMMPALES QUEST']:
            self.assertFalse(ocr.game_title([row(text)]))
        self.assertFalse(ocr.game_title([row('FINAMMPALES QUEST ver1.0.0',20)]))

    def test_main_badge_needs_both_clock_and_hero(self):
        with tempfile.TemporaryDirectory() as root:
            both=match_badges(self.frame(root,badge='badges-two.png'))
            self.assertTrue(both['loading']);self.assertTrue(both['mainClear'])
            clock=match_badges(self.frame(root,badge='badge-loading-only.png'))
            self.assertTrue(clock['loading']);self.assertFalse(clock['mainClear'])
            empty=match_badges(self.frame(root));self.assertFalse(empty['mainClear']);self.assertFalse(empty['loading'])

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_compressed_three_is_read_as_three_not_five(self):
        with tempfile.TemporaryDirectory() as root:
            for fixture,seconds in [('time-54834.png',20914),('time-23215.png',9135)]:
                with self.subTest(fixture=fixture):
                    times,_,_=ocr.recognize(self.frame(root,time=fixture),fixture)
                    self.assertEqual([row['seconds'] for row in times],[seconds])
                    self.assertGreaterEqual(times[0]['passes'],2)

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_numeric_clock_without_result_label_is_not_a_record(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(ocr.recognize(self.frame(root,time='time-54834.png',remove_label=True),'no-label')[0],[])

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_badges_without_the_game_title_are_not_accepted(self):
        with tempfile.TemporaryDirectory() as root:
            times,clear,loading=ocr.recognize(self.frame(root,time='time-54834.png',badge='badges-two.png',title=False),'no-title')
            self.assertEqual((times,clear,loading),([],[],[]))

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_duplicate_ocr_lines_count_as_one_frame(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-54834.png')
            original=ocr.lines
            def repeated(*args,**kwargs):
                rows=original(*args,**kwargs)
                return rows+rows if not kwargs.get('title',False) else rows
            with patch.object(ocr,'lines',side_effect=repeated):
                times,_,_=ocr.recognize(image,'same-frame')
            self.assertEqual(len(times),1)
            self.assertEqual(times[0]['frame'],'same-frame')

    def test_title_retry_preserves_the_original_layout_as_first_choice(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,badge='badges-two.png')
            title_reads=[]
            def title_fallback(*args,**kwargs):
                if not kwargs.get('title'): return []
                title_reads.append(args[1])
                return [] if len(title_reads)==1 else [{'text':'FINAL TALES QUEST ver1.0.0','confidence':90,'x':.08}]
            with patch.object(ocr,'lines',side_effect=title_fallback):
                _,clear,_=ocr.recognize(image,'fallback')
            self.assertGreaterEqual(len(title_reads),2)
            self.assertEqual((title_reads[0][0],title_reads[0][2]),(0,1))
            self.assertTrue(clear)

    def test_low_confidence_consensus_still_requires_the_original_confidence_floor(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-54834.png')
            label={'x':.5,'y':425/900,'width':.19,'height':31/900}
            low_confidence='level\ttext\tconf\n5\t5:48:34\t72\n'
            with patch.object(ocr,'run',return_value=low_confidence):
                self.assertIsNone(ocr.numeric_time(image,label))

if __name__=='__main__': unittest.main()
