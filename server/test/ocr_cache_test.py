"""Exact OCR reuse never changes evidence identity or leaks across videos."""
import sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src'))
import nowloading_ocr as ocr

class CacheRegression(unittest.TestCase):
    def test_exact_pixels_and_settings_reuse_tsv_but_changed_pixels_do_not(self):
        with tempfile.TemporaryDirectory() as root:
            image=Image.new('L',(30,10),255);file=Path(root)/'text.png'
            token=ocr._OCR_CACHE.set({})
            try:
                with patch.object(ocr,'run',return_value='same tsv') as read:
                    self.assertEqual(ocr.cached_tesseract(image,file,'eng',7),'same tsv')
                    ocr.cached_tesseract(image.copy(),file,'eng',7);self.assertEqual(read.call_count,1)
                    image.putpixel((5,5),0);ocr.cached_tesseract(image,file,'eng',7)
                    ocr.cached_tesseract(image,file,'eng',13)
                    ocr.cached_tesseract(image,file,'kor+eng',7)
                    ocr.cached_tesseract(image,file,'eng',7,('-c','tessedit_char_whitelist=0123456789:'))
                    self.assertEqual(read.call_count,5)
            finally:ocr._OCR_CACHE.reset(token)

    def test_cache_is_scoped_to_one_video_and_reset_on_failure(self):
        caches=[]
        def analyze(*args):
            caches.append(ocr._OCR_CACHE.get());self.assertIsNotNone(caches[-1]);caches[-1]['probe']='value'
            if len(caches)==2:raise ValueError('decode failed')
            return {'times':[]}
        with patch.object(ocr,'_analyze_video',side_effect=analyze):
            self.assertEqual(ocr.analyze_video(Path('first.mp4')),{'times':[]})
            self.assertIsNone(ocr._OCR_CACHE.get())
            with self.assertRaises(ValueError):ocr.analyze_video(Path('second.mp4'))
            self.assertIsNone(ocr._OCR_CACHE.get());self.assertIsNot(caches[0],caches[1])

    def test_uncached_standalone_reads_and_cache_bound(self):
        with tempfile.TemporaryDirectory() as root,patch.object(ocr,'run',return_value='tsv') as read:
            image=Image.new('L',(30,10),255);file=Path(root)/'text.png'
            ocr.cached_tesseract(image,file,'eng',7);ocr.cached_tesseract(image,file,'eng',7)
            self.assertEqual(read.call_count,2)
            token=ocr._OCR_CACHE.set({})
            try:
                for i in range(270):ocr.cached_tesseract(image,file,'eng',7,('-c',str(i)))
                self.assertEqual(len(ocr._OCR_CACHE.get()),256)
            finally:ocr._OCR_CACHE.reset(token)

    def test_time_budget_preserves_partial_observations_and_marks_the_scan_incomplete(self):
        token=ocr._DEADLINE.set(2)
        try:
            with patch.object(ocr.time,'monotonic',side_effect=[1,3]),patch.object(ocr,'recognize',return_value=([{'frame':'first','seconds':10}],[],[])) as read:
                result=ocr.analyze_images([('first',Path('first.png')),('unseen',Path('unseen.png'))],'shortcut')
            self.assertEqual(read.call_count,1);self.assertEqual(result['times'][0]['seconds'],10)
            self.assertTrue(result['incompleteScan'])
        finally:ocr._DEADLINE.reset(token)

    def test_context_only_credits_skip_title_ocr_after_time_proof(self):
        with tempfile.TemporaryDirectory() as root:
            file=Path(root)/'black.png';Image.new('RGB',(1600,900),'black').save(file)
            with patch.object(ocr,'match_badges',return_value={'loading':False,'mainClear':False}),patch.object(ocr,'game_anchor',side_effect=AssertionError('no evidence candidate')),patch.object(ocr,'lines',side_effect=AssertionError('no text candidate')):
                self.assertEqual(ocr.recognize(file,'credits',title_context={'timeProven':True}),([],[],[]))

    def test_later_result_time_is_still_read_after_previous_time_proof(self):
        from ocr_regression_test import OCRRegression
        with tempfile.TemporaryDirectory() as root:
            file=OCRRegression().frame(root,time='time-54834.png')
            label={'text':'Loading에 쓴 시간','confidence':95,'x':.49,'y':.47,'width':.2,'height':.04}
            different={'seconds':37554,'text':'10:25:54','confidence':99,'passes':2}
            with patch.object(ocr,'match_badges',return_value={'loading':False,'mainClear':False}),patch.object(ocr,'game_anchor',return_value=True),patch.object(ocr,'lines',return_value=[label]),patch.object(ocr,'numeric_time',return_value=different):
                times,_,_=ocr.recognize(file,'different-result',title_context={'timeProven':True})
            self.assertEqual([row['seconds'] for row in times],[37554])

if __name__=='__main__':unittest.main()
