"""Mode policy regressions use game-title crops and synthetic UI, without chat."""
from pathlib import Path
import shutil,sys,tempfile,unittest
from unittest.mock import patch
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'src'))
import nowloading_modes as modes
import nowloading_ocr as ocr
from nowloading_previews import review_previews
FIXTURES=Path(__file__).with_name('fixtures')/'nowloading'

class ModeRegression(unittest.TestCase):
    def frame(self,root,fixture='mode-japanese-title.png',variant=None):
        image=Image.new('RGB',(1600,900),'black');draw=ImageDraw.Draw(image)
        draw.rectangle((100,50,1500,108),fill='#000080');draw.rectangle((100,109,1500,122),fill='#c0c0c0')
        with Image.open(FIXTURES/fixture) as label:image.paste(label,(460,64) if variant!='chat' else (460,400))
        if variant=='no-frame':draw.rectangle((100,109,1500,122),fill='black')
        if variant=='no-title':draw.rectangle((100,50,1500,108),fill='black')
        file=Path(root)/'main-0001.png';image.save(file);return file

    def test_normalization_handles_japanese_halfwidth_and_spaces_without_confusing_classic(self):
        for text in ['カジュアルモード','カ ジュ ア ル モー ド','ｶｼﾞｭｱﾙﾓｰﾄﾞ','캐주얼 모드','CASUAL MODE']:
            self.assertTrue(modes.casual_label(text),text)
        for text in ['クラシックモード','클래식 모드','캐릭터 모드','カジュアル','모드','通常モード']:
            self.assertFalse(modes.casual_label(text),text)

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract with jpn/kor/eng required')
    def test_real_japanese_and_korean_title_markers_block_but_classic_does_not(self):
        with tempfile.TemporaryDirectory() as root:
            for fixture in ['mode-japanese-title.png','mode-japanese-heldout.png','mode-korean-title.png','mode-classic-title.png','mode-japanese-classic.png']:
                with self.subTest(fixture=fixture):
                    result=modes.scan_modes([('main-0001.png',self.frame(root,fixture))],Path(root))
                    self.assertEqual(result['modeCheck']['status'],'complete' if 'classic' in fixture else 'casual')
                    if 'classic' not in fixture:self.assertGreaterEqual(result['casualModeFrames'][0]['confidence'],70)

    def test_template_rejects_incomplete_mirrored_and_different_mode_labels(self):
        with tempfile.TemporaryDirectory() as root:
            label,_=modes.title_labels(self.frame(root))[0]
            tight=label.crop(modes.ImageOps.invert(label).getbbox())
            self.assertIsNotNone(modes.image_label(label))
            self.assertIsNone(modes.image_label(tight.crop((round(tight.width*.16),0,tight.width,tight.height))))
            self.assertIsNone(modes.image_label(tight.transpose(Image.Transpose.FLIP_LEFT_RIGHT)))
            classic,_=modes.title_labels(self.frame(root,'mode-classic-title.png'))[0]
            self.assertIsNone(modes.image_label(classic))

    def test_chat_text_and_marker_without_framed_blue_title_do_not_trigger_mode_ocr(self):
        with tempfile.TemporaryDirectory() as root:
            for variant in ['chat','no-frame','no-title']:
                with self.subTest(variant=variant):self.assertEqual(modes.title_labels(self.frame(root,variant=variant)),[])

    def test_yellow_badge_overlay_at_title_edge_is_ignored_without_hiding_a_mode_label(self):
        with tempfile.TemporaryDirectory() as root:
            file=self.frame(root,'mode-classic-title.png')
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((1380,100,1460,119),fill='#ffff00');image.save(file)
            self.assertEqual(len(modes.title_labels(file)),1)
            file=self.frame(root)
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((1380,100,1460,119),fill='#ffff00');image.save(file)
            self.assertEqual(len(modes.title_labels(file)),1)

    def test_yellow_chat_outside_the_title_window_is_not_a_mode_candidate(self):
        with tempfile.TemporaryDirectory() as root:
            image=Image.new('RGB',(1600,900),'black');draw=ImageDraw.Draw(image)
            draw.rectangle((120,50,1480,108),fill='#000080');draw.rectangle((120,109,1480,122),fill='#c0c0c0')
            for x in range(8,80,8):draw.rectangle((x,69,x+3,81),fill='#ffff00')
            file=Path(root)/'main-0001.png';image.save(file)
            self.assertEqual(modes.title_labels(file),[])
            with patch.object(modes,'ensure_languages'),patch.object(modes,'read_label') as read:
                result=modes.scan_modes([(file.name,file)],Path(root))
            read.assert_not_called();self.assertEqual(result['modeCheck']['status'],'complete')
            self.assertEqual(result['modeCandidateFrames'],[])

    def test_fragmented_title_bar_does_not_hide_a_real_mode_candidate(self):
        with tempfile.TemporaryDirectory() as root:
            file=self.frame(root)
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((850,50,870,108),fill='white');image.save(file)
            self.assertEqual(len(modes.title_labels(file)),1)

    def test_missing_language_model_fails_instead_of_silently_passing(self):
        modes.ensure_languages.cache_clear()
        try:
            with patch.object(modes.subprocess,'run',return_value=type('Result',(),{'stdout':'List of languages:\neng\nkor\n'})()):
                with self.assertRaises(RuntimeError):modes.ensure_languages()
        finally:modes.ensure_languages.cache_clear()

    def test_low_confidence_and_classic_text_cannot_be_promoted_to_a_casual_marker(self):
        with tempfile.TemporaryDirectory() as root:
            for text,confidence in [('カジュアルモード',69),('クラシックモード',99)]:
                output=f'level\ttext\tconf\n5\t{text}\t{confidence}\n'
                with patch.object(modes.subprocess,'run',return_value=type('Result',(),{'stdout':output})()):
                    result=modes.read_label(Image.new('L',(80,30),255),Path(root))
                    if result:self.assertEqual(result['mode'],'classic')
                    else:self.assertEqual(confidence,69)

    def test_duplicate_label_pixels_are_read_once_and_candidate_budget_fails_to_manual(self):
        with tempfile.TemporaryDirectory() as root:
            label=Image.new('L',(80,30),255);box=(.1,.1,.3,.2)
            with patch.object(modes,'ensure_languages'),patch.object(modes,'title_labels',return_value=[(label,box)]),patch.object(modes,'read_label',return_value=None) as read:
                result=modes.scan_modes([(f'main-{i:04}.png',Path('unused')) for i in range(90)],Path(root))
            self.assertEqual(read.call_count,1);self.assertEqual(result['modeCheck']['checkedFrames'],90)
            labels=[(Image.new('L',(80,30),i),box) for i in range(13)]
            with patch.object(modes,'ensure_languages'),patch.object(modes,'title_labels',return_value=labels),patch.object(modes,'read_label',return_value=None) as read:
                result=modes.scan_modes([('main-0001.png',Path('unused'))],Path(root))
            self.assertEqual(read.call_count,12);self.assertEqual(result['modeCheck']['status'],'incomplete')

    def test_unreadable_mode_label_never_counts_as_a_clean_classic_record(self):
        with tempfile.TemporaryDirectory() as root:
            with patch.object(modes,'ensure_languages'),patch.object(modes,'title_labels',return_value=[(Image.new('L',(80,30),255),(.1,.1,.3,.2))]),patch.object(modes,'read_label',return_value=None):
                result=modes.scan_modes([('main-0001.png',Path('unused'))],Path(root))
            self.assertEqual(result['modeCheck']['status'],'incomplete')
            self.assertEqual(result['modeCandidateFrames'][0]['frame'],'main-0001.png')

    def test_confident_detection_stops_without_reading_more_frames(self):
        with tempfile.TemporaryDirectory() as root:
            with patch.object(modes,'ensure_languages'),patch.object(modes,'title_labels',return_value=[(Image.new('L',(80,30),255),(.1,.1,.3,.2))]) as locate,patch.object(modes,'read_label',return_value={'text':'カジュアルモード','confidence':95}):
                result=modes.scan_modes([('main-0001.png',Path('one')),('main-0002.png',Path('two'))],Path(root))
            self.assertEqual(locate.call_count,1);self.assertEqual(result['casualModeFrames'][0]['frame'],'main-0001.png')

    def test_video_short_circuits_time_and_badges_when_mode_is_casual_or_incomplete(self):
        for status in ['casual','incomplete']:
            check={'casualModeFrames':[{'frame':'main-0001.png'}] if status=='casual' else [],'modeCheck':{'status':status}}
            with tempfile.TemporaryDirectory() as root,patch.object(ocr,'run',side_effect=lambda args,**kw:'{"format":{"duration":"10"}}' if args[0]=='ffprobe' else ''),patch.object(ocr.modes,'scan_modes',return_value=check),patch.object(ocr,'analyze_images',side_effect=AssertionError('Manual mode must skip heavy approval OCR')):
                result=ocr.analyze_video(Path(root)/'fixture.mp4','record')
            self.assertEqual(result['modeCheck']['status'],status);self.assertEqual(result['times'],[])

    def test_ending_only_never_runs_mode_check_even_without_japanese_models(self):
        with tempfile.TemporaryDirectory() as root,patch.object(ocr,'run',side_effect=lambda args,**kw:'{"format":{"duration":"10"}}' if args[0]=='ffprobe' else ''),patch.object(ocr.modes,'scan_modes',side_effect=AssertionError('Ending mode exception')),patch.object(ocr,'analyze_images',return_value={'times':[],'clearBadgeFrames':[],'loadingBadgeFrames':[],'trueEndingBadgeFrames':[]}):
            result=ocr.analyze_video(Path(root)/'fixture.mp4','ending')
        self.assertNotIn('modeCheck',result)

    def test_review_preview_includes_only_mode_crop_and_keeps_approval_observations(self):
        with tempfile.TemporaryDirectory() as root:
            file=self.frame(root)
            result={'casualModeFrames':[{'frame':file.name,'text':'カジュアルモード','previewBox':(.28,.07,.43,.12)}]}
            previews=review_previews(Path(root),result)
            self.assertEqual([row['kind'] for row in previews],['mode']);self.assertTrue(previews[0]['recognized']);self.assertEqual(result['casualModeFrames'][0]['text'],'カジュアルモード')

if __name__=='__main__':unittest.main()
