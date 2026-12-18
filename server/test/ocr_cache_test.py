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

if __name__=='__main__':unittest.main()
