"""The held-out game-only menu crop contains no chat or broadcaster portrait."""
from pathlib import Path
import sys,tempfile,unittest
from unittest.mock import patch
from PIL import Image,ImageDraw,ImageEnhance
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'src'))
import nowloading_logos as logos
import nowloading_ocr as ocr
FIXTURES=Path(__file__).with_name('fixtures')/'nowloading'

class MenuRefinementRegression(unittest.TestCase):
    def frame(self,root,variant='full'):
        image=Image.new('RGB',(1280,720),'black')
        draw=ImageDraw.Draw(image)
        draw.rectangle((94,26,1188,60),fill='#000080')
        draw.rectangle((94,61,1188,71),fill='#c0c0c0')
        with Image.open(FIXTURES/'menu-logo-scale466.png') as source: logo=source.convert('RGB')
        if variant=='half':ImageDraw.Draw(logo).rectangle((530,0,1060,274),fill='black')
        if variant=='dim':logo=ImageEnhance.Brightness(logo).enhance(.45)
        if variant!='none':image.paste(logo,(100,156))
        file=Path(root)/'menu.png';image.save(file);return file

    def test_independent_menu_scale_missed_by_the_fast_grid_uses_strict_refinement(self):
        with tempfile.TemporaryDirectory() as root:
            image=logos.preview(self.frame(root))
            self.assertIsNone(logos._menu_logo(image))
            hit=logos.menu_logo(image)
            self.assertEqual(hit['source'],'menu-logo')
            self.assertGreaterEqual(hit['confidence'],94)

    def test_a_full_logo_with_a_window_confirms_the_game_without_title_text(self):
        with tempfile.TemporaryDirectory() as root:
            file=self.frame(root);context={}
            with patch.object(ocr,'lines',return_value=[]):
                self.assertTrue(ocr.game_anchor(file,context))
                self.assertEqual(context['menuAnchor']['source'],'menu-logo')
                self.assertEqual(ocr.recognize(file,'logo-only'),([],[],[]))
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((90,20,1190,76),fill='black');image.save(file)
            with patch.object(ocr,'lines',return_value=[]):self.assertFalse(ocr.game_anchor(file))

    def test_fine_search_is_not_spent_on_black_credits_or_gameplay_without_menu_sky(self):
        image=Image.new('RGB',(640,360),'black')
        with patch.object(logos,'_menu_logo',return_value=None) as search:
            self.assertIsNone(logos.menu_logo(image))
            self.assertEqual(search.call_count,1)

    def test_proven_badge_bright_menu_skips_image_search_but_preserves_title_context(self):
        with tempfile.TemporaryDirectory() as root:
            image=Image.new('RGB',(1280,720),'white')
            ImageDraw.Draw(image).rectangle((94,26,1188,60),fill='#000080')
            file=Path(root)/'bright-menu.png';image.save(file);context={}
            rows=[{'text':'TALES QUEST ver1.0.2','confidence':90,'x':.08}]
            with patch.object(ocr,'lines',return_value=rows),patch.object(ocr.logos,'menu_logo',side_effect=AssertionError('badge already proven')),patch.object(ocr,'match_desktop',side_effect=AssertionError('not a result screen')),patch.object(ocr,'match_badges',side_effect=AssertionError('badge already proven')):
                self.assertEqual(ocr.recognize(file,'later-menu',inspect_badges=False,title_context=context),([],[],[]))
            self.assertIn('window',context)
            self.assertTrue(context['titles'])
            self.assertTrue(all('TALES QUEST' in text for text in context['titles']))

    def test_a_partial_dimmed_or_missing_logo_cannot_bypass_original_verification(self):
        with tempfile.TemporaryDirectory() as root:
            for variant in ['half','dim','none']:
                with self.subTest(variant=variant):
                    self.assertIsNone(logos.menu_logo(logos.preview(self.frame(root,variant))))

if __name__=='__main__':unittest.main()
