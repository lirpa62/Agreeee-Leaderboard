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
from nowloading_desktop import match_desktop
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
    def test_thin_compressed_seven_uses_bounded_threshold_retry(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-71228.png')
            original=ocr.run
            thresholds=[]
            def trace(args,**kwargs):
                if args[0]=='tesseract' and 'digits.png' in args[1]: thresholds.append(args)
                return original(args,**kwargs)
            with patch.object(ocr,'run',side_effect=trace):
                times,_,_=ocr.recognize(image,'thin-strokes')
            self.assertEqual([row['seconds'] for row in times],[25948])
            self.assertGreaterEqual(times[0]['confidence'],75)
            self.assertGreaterEqual(times[0]['passes'],2)
            self.assertEqual(len(thresholds),5)

    def test_successful_original_thresholds_do_not_run_retry(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-54834.png')
            label={'x':.5,'y':425/900,'width':.19,'height':31/900}
            output='level\ttext\tconf\n5\t5:48:34\t95\n'
            with patch.object(ocr,'run',return_value=output) as read:
                result=ocr.numeric_time(image,label)
            self.assertEqual(result['seconds'],20914)
            self.assertEqual(read.call_count,3)

    def test_retry_cannot_accept_one_high_confidence_observation(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-54834.png')
            label={'x':.5,'y':425/900,'width':.19,'height':31/900}
            good='level\ttext\tconf\n5\t5:48:34\t95\n'
            weak='level\ttext\tconf\n5\t5:48:34\t60\n'
            with patch.object(ocr,'run',side_effect=[good,weak,weak,weak,weak]):
                self.assertIsNone(ocr.numeric_time(image,label))

    def test_two_lower_confidence_binary_votes_need_original_shade_agreement(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-54834.png')
            label={'x':.5,'y':425/900,'width':.19,'height':31/900}
            binary='level\ttext\tconf\n5\t5:48:54\t79\n'
            weak='level\ttext\tconf\n5\t5:48:54\t60\n'
            other='level\ttext\tconf\n5\t5:48:34\t90\n'
            for original in [binary,weak,other]:
                with self.subTest(original=original):
                    with patch.object(ocr,'run',side_effect=[binary,weak,weak,binary,weak,original]):
                        result=ocr.numeric_time(image,label)
                    if original==binary:
                        self.assertEqual(result['seconds'],20934)
                        self.assertTrue(result['originalConfirmed'])
                    else:
                        self.assertIsNone(result)

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_scrolling_three_five_ambiguity_is_excluded(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-32432-scrolled.png')
            label={'x':788/1600,'y':410/900,'width':303/1600,'height':56/900}
            self.assertIsNone(ocr.numeric_time(image,label))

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

    def test_title_retry_keeps_original_full_layout_after_clean_window_crop(self):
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
            self.assertGreater(title_reads[0][0],0);self.assertLess(title_reads[0][2],1)
            self.assertEqual((title_reads[1][0],title_reads[1][2]),(0,1))
            self.assertTrue(clear)

    def test_low_confidence_consensus_still_requires_the_original_confidence_floor(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,time='time-54834.png')
            label={'x':.5,'y':425/900,'width':.19,'height':31/900}
            low_confidence='level\ttext\tconf\n5\t5:48:34\t72\n'
            with patch.object(ocr,'run',return_value=low_confidence):
                self.assertIsNone(ocr.numeric_time(image,label))


class OverlayRegression(unittest.TestCase):
    def loading_frame(self,root,covered=True,title=True):
        file=OCRRegression().frame(root,title=title)
        with Image.open(file) as source:image=source.convert('RGB')
        with Image.open(FIXTURES/'badge-loading-covered.png') as crop:image.paste(crop,(1295,109))
        if not covered:ImageDraw.Draw(image).rectangle((1295,109,1348,164),fill='#ffffff')
        image.save(file);return file

    def test_partly_covered_loading_badge_has_distinct_visible_clock(self):
        with tempfile.TemporaryDirectory() as root:
            match=match_badges(self.loading_frame(root))
            self.assertTrue(match['loading']);self.assertFalse(match['mainClear'])
            self.assertEqual(match['loadingPartial']['partial'],'top')
            self.assertGreaterEqual(match['loadingPartial']['comparedFraction'],.64)

    def test_partly_covered_hero_requires_its_visible_face_and_matching_clock(self):
        with tempfile.TemporaryDirectory() as root:
            file=OCRRegression().frame(root,badge='badges-two.png')
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((1348,100,1420,120),fill='#ffffff');image.save(file)
            match=match_badges(file)
            self.assertTrue(match['loading']);self.assertTrue(match['mainClear'])
            self.assertEqual(match['mainPartial']['partial'],'top')
            self.assertGreaterEqual(match['mainPartial']['comparedFraction'],.64)
            ImageDraw.Draw(image).rectangle((1280,95,1350,170),fill='#ffffff');image.save(file)
            self.assertFalse(match_badges(file)['mainClear'])

    def test_overlay_alone_or_mostly_covered_badge_cannot_prove_completion(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertFalse(match_badges(self.loading_frame(root,covered=False))['loading'])
            file=self.loading_frame(root)
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((1290,100,1350,148),fill='#ffffff');image.save(file)
            self.assertFalse(match_badges(file)['loading'])
            # The hero keeps less than a third of its face, as in a chat overlay.
            file=OCRRegression().frame(root,badge='badges-two.png')
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((1368,95,1420,170),fill='#ffffff');image.save(file)
            match=match_badges(file)
            self.assertTrue(match['loading']);self.assertFalse(match['mainClear'])

    def test_visible_clock_does_not_stand_in_for_main_or_ending_badges(self):
        with tempfile.TemporaryDirectory() as root:
            file=OCRRegression().frame(root,badge='badge-loading-only.png')
            with Image.open(file) as source:image=source.convert('RGB')
            # Two identical clocks must never become a clock/hero pair.
            crop=image.crop((1290,100,1348,165));image.paste(crop,(1350,100));image.save(file)
            match=match_badges(file)
            self.assertTrue(match['loading']);self.assertFalse(match['mainClear'])
            self.assertFalse(match_badges(file,include_ending=True).get('trueEnding'))

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required')
    def test_partial_badge_still_requires_independent_game_identification(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(ocr.recognize(self.loading_frame(root,title=False),'no-game'),([],[],[]))

    def palette_frame(self,root,hide_label=False):
        file=OCRRegression().frame(root,title=False,time='time-34628.png')
        with Image.open(file) as source:image=source.convert('RGB')
        draw=ImageDraw.Draw(image);draw.rectangle((120,73,1480,84),fill='#c0c0c0')
        with Image.open(FIXTURES/'desktop-icons-palette.png') as crop:image.paste(crop,(20,318))
        if hide_label:draw.rectangle((20,481,105,510),fill='#429aaa')
        image.save(file);return file

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required')
    def test_different_icon_palette_requires_both_readable_labels_and_numeric_consensus(self):
        with tempfile.TemporaryDirectory() as root:
            file=self.palette_frame(root)
            self.assertIsNone(match_desktop(file))
            self.assertIsNotNone(match_desktop(file,palette=True))
            times,clear,loading=ocr.recognize(file,'palette')
            self.assertEqual([row['seconds'] for row in times],[13588])
            self.assertGreaterEqual(times[0]['passes'],2)
            self.assertEqual((clear,loading),([],[]))
            self.assertEqual(ocr.recognize(self.palette_frame(root,True),'no-help-label'),([],[],[]))

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required')
    def test_menu_logo_can_identify_game_but_cannot_supply_a_badge(self):
        with tempfile.TemporaryDirectory() as root:
            file=OCRRegression().frame(root,title=False)
            with Image.open(file) as source:image=source.convert('RGB')
            ImageDraw.Draw(image).rectangle((120,73,1480,84),fill='#c0c0c0')
            with Image.open(FIXTURES/'menu-logo-heldout.png') as logo:image.paste(logo,(160,190))
            image.save(file);context={}
            self.assertTrue(ocr.game_anchor(file,context))
            self.assertEqual(context['menuAnchor']['source'],'menu-logo')
            self.assertEqual(ocr.recognize(file,'menu-only'),([],[],[]))
            ImageDraw.Draw(image).rectangle((110,30,1490,90),fill='#000000');image.save(file)
            self.assertFalse(ocr.game_anchor(file))


class ObscuredTitleRegression(unittest.TestCase):
    def contexts(self):
        def context(text,verified=False,window=(1600,900,35,72)):
            return {'titles':[text],'verified':verified,'window':window,'rightEdge':136}
        return {
            'main-0012.png':context('FINAL TALES QUEST ver1.0.2',True),
            'main-0013.png':context('ES QUEST ver1.0.2'),
            'main-0014.png':context('ES QUEST ver1.0.2'),
            'main-0016.png':context('FINAL TALES QUEST ver1.0.2',True),
        }

    def test_partial_title_requires_matching_full_titles_on_both_sides(self):
        contexts=self.contexts()
        self.assertEqual(ocr.neighboring_title_pair('main-0013.png',contexts),['main-0012.png','main-0016.png'])
        for missing in ['main-0012.png','main-0016.png']:
            changed={key:value for key,value in contexts.items() if key!=missing}
            self.assertIsNone(ocr.neighboring_title_pair('main-0013.png',changed))
        self.assertIsNone(ocr.neighboring_title_pair('end-0001.png',contexts))
        self.assertIsNone(ocr.neighboring_title_pair('main-0012.png',contexts))

    def test_wrong_game_version_layout_or_distant_neighbor_cannot_authorize_time(self):
        variants=[
            ('main-0016.png','titles',['OTHER GAME ver1.0.2']),
            ('main-0016.png','titles',['FINAL TALES QUEST ver1.0.3']),
            ('main-0013.png','titles',['ES QUEST ver1.0.3']),
            ('main-0013.png','titles',['OTHER QUEST ver1.0.2']),
            ('main-0013.png','titles',['ES QUEST']),
            ('main-0016.png','verified',False),
            ('main-0016.png','window',(1280,720,35,72)),
            ('main-0016.png','window',(1600,900,50,87)),
            ('main-0016.png','rightEdge',120),
            ('main-0013.png','rightEdge',None),
        ]
        for frame,key,value in variants:
            with self.subTest(frame=frame,key=key,value=value):
                contexts=self.contexts();contexts[frame][key]=value
                self.assertIsNone(ocr.neighboring_title_pair('main-0013.png',contexts))
        contexts=self.contexts();contexts['main-0020.png']=contexts.pop('main-0016.png')
        self.assertIsNone(ocr.neighboring_title_pair('main-0013.png',contexts))

    def test_recovery_never_receives_the_submitted_time_or_adds_badge_proof(self):
        contexts=self.contexts();result={'times':[],'frameCount':4,'clearBadgeFrames':[],'loadingBadgeFrames':[]}
        def recognize(image,frame,*,inspect_badges,neighboring_titles):
            self.assertFalse(inspect_badges)
            self.assertEqual(neighboring_titles,['main-0012.png','main-0016.png'])
            return [{'frame':frame,'seconds':25411}],[],[]
        with patch.object(ocr,'recognize',side_effect=recognize) as read:
            ocr.recover_obscured_times([(name,Path(name)) for name in contexts],contexts,result)
        self.assertEqual(read.call_count,2)
        self.assertEqual(len({row['frame'] for row in result['times']}),2)
        self.assertEqual(result['clearBadgeFrames'],[])

    def test_recovery_is_bounded_and_never_hides_existing_time_conflicts(self):
        contexts=self.contexts();images=[(name,Path(name)) for name in contexts]
        for times in [[{'frame':'one','seconds':1},{'frame':'two','seconds':2}],
                      [{'frame':'one','seconds':1},{'frame':'two','seconds':1}]]:
            with patch.object(ocr,'recognize',side_effect=AssertionError('Already decided')):
                ocr.recover_obscured_times(images,contexts,{'times':times})
        with patch.object(ocr,'neighboring_title_pair',return_value=['before','after']),patch.object(ocr,'recognize',return_value=([],[],[])) as read:
            ocr.recover_obscured_times([('frame',Path('unused'))]*20,{}, {'times':[],'frameCount':20})
        self.assertEqual(read.call_count,6)

    def test_a_later_recovery_disagreement_is_not_hidden_by_two_matches(self):
        contexts=self.contexts();contexts['main-0015.png']=contexts['main-0014.png'].copy()
        result={'times':[],'frameCount':5}
        def recognize(image,frame,**kwargs):
            return [{'frame':frame,'seconds':25431 if frame=='main-0015.png' else 25411}],[],[]
        with patch.object(ocr,'recognize',side_effect=recognize):
            ocr.recover_obscured_times(sorted((name,Path(name)) for name in contexts),contexts,result)
        self.assertEqual([row['seconds'] for row in result['times']],[25411,25411,25431])

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_verified_neighbors_preserve_numeric_consensus_and_time_provenance(self):
        helper=OCRRegression()
        with tempfile.TemporaryDirectory() as root:
            for fixture,seconds in [('time-54834.png',20914),('time-70331.png',25411)]:
                with self.subTest(fixture=fixture):
                    image=helper.frame(root,time=fixture,title=False)
                    self.assertEqual(ocr.recognize(image,'main-0013.png',inspect_badges=False)[0],[])
                    times,clear,loading=ocr.recognize(image,'main-0013.png',inspect_badges=False,neighboring_titles=['main-0012.png','main-0016.png'])
                    self.assertEqual([row['seconds'] for row in times],[seconds])
                    self.assertEqual(times[0]['anchorSource'],'neighboring-game-titles')
                    self.assertEqual(times[0]['anchorFrames'],['main-0012.png','main-0016.png'])
                    self.assertGreaterEqual(times[0]['passes'],2)
                    self.assertEqual((clear,loading),([],[]))


class DesktopAnchorRegression(unittest.TestCase):
    def frame(self,root,variant=None,heldout=False):
        file=OCRRegression().frame(root,time='time-80001.png',title=False)
        with Image.open(file) as source:image=source.convert('RGB')
        draw=ImageDraw.Draw(image)
        draw.rectangle((120,73,1480,84),fill='#c0c0c0')
        with Image.open(FIXTURES/('desktop-icons-heldout.png' if heldout else 'desktop-icons.png')) as icons:image.paste(icons,(20,248))
        if variant=='covered-top':draw.rectangle((10,245,105,279),fill='#141414')
        if variant=='no-folder':draw.rectangle((10,245,105,330),fill='#000000')
        if variant=='no-help':draw.rectangle((10,335,105,410),fill='#000000')
        if variant=='only-label':draw.rectangle((10,245,105,305),fill='#000000')
        if variant=='no-window':draw.rectangle((110,30,1490,90),fill='#000000')
        if variant=='no-gray-frame':draw.rectangle((120,73,1480,84),fill='#000000')
        if variant=='no-blue-titlebar':draw.rectangle((110,30,1490,72),fill='#000000')
        if variant=='no-label':draw.rectangle((780,410,1140,465),fill='#000000')
        if variant=='no-clock':draw.rectangle((780,480,1140,550),fill='#000000')
        if variant=='wrong-order':
            first=image.crop((10,245,105,330));second=image.crop((10,335,105,420))
            image.paste(second,(10,245));image.paste(first,(10,335))
        if variant=='wide-gap':
            help_icon=image.crop((10,335,105,420));draw.rectangle((10,335,105,420),fill='#000000');image.paste(help_icon,(10,480))
        if variant=='bright-result':draw.rectangle((560,108,1520,880),fill='#ffffff')
        image.save(file);return file

    def test_known_folder_help_pair_and_partial_folder_are_matched(self):
        with tempfile.TemporaryDirectory() as root:
            for variant in [None,'covered-top']:
                with self.subTest(variant=variant):
                    match=match_desktop(self.frame(root,variant))
                    self.assertIsNotNone(match)
                    self.assertGreaterEqual(match['confidence'],89)
            self.assertEqual(match['folderProof'],'base-and-label')

    def test_held_out_icons_from_a_different_video_scale_are_matched(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertIsNotNone(match_desktop(self.frame(root,heldout=True)))

    def test_missing_icons_wrong_order_spacing_or_window_are_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            for variant in ['no-folder','no-help','only-label','no-window','no-gray-frame','no-blue-titlebar','no-clock','wrong-order','wide-gap','bright-result']:
                with self.subTest(variant=variant):
                    file=self.frame(root,variant)
                    self.assertIsNone(match_desktop(file))
                    self.assertIsNone(match_desktop(file,palette=True))

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_desktop_supports_time_with_existing_consensus_but_never_badge_proof(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,'covered-top')
            self.assertFalse(ocr.game_anchor(image))
            times,clear,loading=ocr.recognize(image,'icons')
            self.assertEqual([row['seconds'] for row in times],[28801])
            self.assertEqual(times[0]['anchorSource'],'desktop-icons')
            self.assertGreaterEqual(times[0]['confidence'],75)
            self.assertGreaterEqual(times[0]['passes'],2)
            self.assertEqual((clear,loading),([],[]))

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real pixel OCR regression')
    def test_icons_and_clock_without_loading_label_do_not_count_as_time(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root,'no-label')
            self.assertIsNone(match_desktop(image))
            self.assertEqual(ocr.recognize(image,'no-label')[0],[])

    def test_desktop_does_not_bypass_numeric_confidence_or_affect_ending_only(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.frame(root)
            rows=[{'text':'Loading에 쓴 시간','confidence':90,'x':.5,'y':.46,'width':.2,'height':.04}]
            with patch.object(ocr,'game_anchor',return_value=False),patch.object(ocr,'lines',return_value=rows),patch.object(ocr,'numeric_time',return_value=None):
                self.assertEqual(ocr.recognize(image,'low-confidence')[0],[])
            other_label=[{**rows[0],'text':'Loading 플레이 시간'}]
            with patch.object(ocr,'game_anchor',return_value=False),patch.object(ocr,'lines',return_value=other_label),patch.object(ocr,'numeric_time',side_effect=AssertionError('Not the result label')):
                self.assertEqual(ocr.recognize(image,'other-clock')[0],[])
            with patch.object(ocr,'match_desktop',side_effect=AssertionError('Ending-only must keep its own badge rules')):
                with patch.object(ocr,'match_badges',return_value={'loading':False,'mainClear':False}):
                    self.assertEqual(ocr.recognize(image,'ending',include_ending=True,skip_times=True),([],[],[]))


class EndingRegression(unittest.TestCase):
    def portrait(self,root,variant=None):
        image=Image.new('RGB',(1280,2277),'black')
        with Image.open(FIXTURES/'badges-three-portrait.png') as crop:image.paste(crop,(0,680))
        draw=ImageDraw.Draw(image)
        if variant=='two':draw.rectangle((1080,765,1145,835),fill='#4bb7f5')
        if variant=='wrong-third':image.paste(image.crop((1017,768,1070,831)),(1080,768))
        if variant=='no-window':draw.rectangle((0,680,1279,740),fill='black')
        file=Path(root)/'portrait.png';image.save(file);return file

    def test_three_known_badges_in_portrait_without_hover_or_full_title(self):
        with tempfile.TemporaryDirectory() as root:
            result=match_badges(self.portrait(root),include_ending=True)
            self.assertTrue(result['loading']);self.assertTrue(result['mainClear']);self.assertTrue(result['trueEnding']);self.assertTrue(result['windowAnchor'])

    def test_missing_or_wrong_third_badge_cannot_prove_ending(self):
        with tempfile.TemporaryDirectory() as root:
            for variant in ['two','wrong-third']:
                with self.subTest(variant=variant):
                    result=match_badges(self.portrait(root,variant),include_ending=True)
                    self.assertTrue(result['mainClear']);self.assertFalse(result['trueEnding'])

    def test_portrait_triple_without_game_window_is_not_accepted(self):
        with tempfile.TemporaryDirectory() as root:
            with patch.object(ocr,'game_anchor',return_value=False):
                self.assertEqual(ocr.recognize(self.portrait(root,'no-window'),'none',include_ending=True,skip_times=True),([],[],[]))

    def test_badge_only_skips_time_ocr_and_stops_after_two_distinct_frames(self):
        row=lambda frame:{'frame':frame,'text':'3 badges','allThree':True,'kind':'true-ending'}
        def recognize(image,frame,**kwargs):
            self.assertTrue(kwargs['skip_times']);self.assertTrue(kwargs['include_ending']);return [],[row(frame)],[]
        with patch.object(ocr,'recognize',side_effect=recognize) as read:
            result=ocr.analyze_images([('one',Path('one')),('two',Path('two')),('unused',Path('unused'))],kind='ending')
        self.assertEqual(result['times'],[]);self.assertEqual(len(result['trueEndingBadgeFrames']),2);self.assertEqual(read.call_count,2)
        with tempfile.TemporaryDirectory() as root:
            with patch.object(ocr,'game_anchor',return_value=False),patch.object(ocr,'numeric_time',side_effect=AssertionError('time OCR must not run')):
                times,badges,_=ocr.recognize(self.portrait(root),'one',include_ending=True,skip_times=True)
            self.assertEqual(times,[]);self.assertTrue(any(row.get('allThree') for row in badges))


    def test_ending_without_a_triple_does_not_launch_text_ocr(self):
        with patch.object(ocr,'match_badges',return_value={'loading':True,'mainClear':True,'trueEnding':False}),patch.object(ocr,'game_anchor',side_effect=AssertionError('No title OCR for missing ending badge')):
            self.assertEqual(ocr.recognize(Path('unused'),'two-only',include_ending=True,skip_times=True),([],[],[]))

    def test_ending_window_anchor_skips_title_but_keeps_missing_window_fallback(self):
        visual={'loading':True,'mainClear':True,'trueEnding':True,'windowAnchor':True,'loadingConfidence':95,'mainConfidence':94,'endingConfidence':93}
        with patch.object(ocr,'match_badges',return_value=visual),patch.object(ocr,'game_anchor',side_effect=AssertionError('No title OCR for anchored triple')):
            self.assertTrue(any(row.get('allThree') for row in ocr.recognize(Path('unused'),'triple',include_ending=True,skip_times=True)[1]))
        visual['windowAnchor']=False
        for anchor in [False,True]:
            with patch.object(ocr,'match_badges',return_value=visual),patch.object(ocr,'game_anchor',return_value=anchor) as title:
                result=ocr.recognize(Path('unused'),'fallback',include_ending=True,skip_times=True)
            title.assert_called_once();self.assertEqual(any(row.get('allThree') for row in result[1]),anchor)


class TimeRefinementRegression(unittest.TestCase):
    def result(self, observations=None):
        return {'times': observations if observations is not None else [
            {'frame':'main-0021.png','seconds':37553,'text':'10:25:53','confidence':94.9}
        ], 'clearBadgeFrames':[], 'loadingBadgeFrames':[], 'frameCount':58}

    def test_refinement_is_bounded_and_only_runs_for_one_consistent_coarse_frame(self):
        self.assertEqual(ocr.time_refinement_window(self.result(),76),(40.25,1.5))
        for observations in [[],[
            {'frame':'main-0021.png','seconds':37553},{'frame':'main-0022.png','seconds':37553}
        ],[
            {'frame':'main-0021.png','seconds':37553},{'frame':'main-0021.png','seconds':37554}
        ],[{'frame':'end-0001.png','seconds':37553}],[{'frame':'main-9999.png','seconds':37553}]]:
            self.assertIsNone(ocr.time_refinement_window(self.result(observations),76))
        window=ocr.time_refinement_window(self.result([{'frame':'main-0001.png','seconds':1}]),.8)
        self.assertGreaterEqual(window[0],0);self.assertLessEqual(sum(window),.8)

    def fake_frames(self, root, count):
        for index in range(1,count+1): (Path(root)/f'refine-{index:04}.png').touch()

    def test_two_distinct_refinement_frames_confirm_without_the_submitted_time(self):
        with tempfile.TemporaryDirectory() as root:
            self.fake_frames(root,12);result=self.result()
            def recognize(file, frame, **options):
                return ([{'frame':frame,'seconds':37553,'text':'10:25:53','confidence':96}],[],[])
            with patch.object(ocr,'run') as decode, patch.object(ocr,'recognize',side_effect=recognize) as read:
                ocr.refine_time(Path(root)/'clip.mp4',Path(root),['ffmpeg'],result,76)
            self.assertEqual(len(result['times']),3);self.assertEqual(read.call_count,2)
            self.assertTrue(all(call.kwargs.get('inspect_badges') is False for call in read.call_args_list))
            self.assertEqual(result['frameCount'],60)
            args=decode.call_args.args[0]
            self.assertIn('vfr',args);self.assertNotIn('37553',args)
            self.assertIn("select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.125)',scale=1600:-2",args)

    def test_one_confirming_refinement_cannot_count_the_original_frame_twice(self):
        with tempfile.TemporaryDirectory() as root:
            self.fake_frames(root,1);result=self.result()
            with patch.object(ocr,'run'), patch.object(ocr,'recognize',return_value=([
                {'frame':'refine-0001.png','seconds':37553,'text':'10:25:53'}
            ],[],[])):
                ocr.refine_time(Path(root)/'clip.mp4',Path(root),['ffmpeg'],result,76)
            self.assertEqual(len(result['times']),1)

    def test_conflicting_refinement_is_retained_for_manual_review(self):
        with tempfile.TemporaryDirectory() as root:
            self.fake_frames(root,1);result=self.result()
            with patch.object(ocr,'run'), patch.object(ocr,'recognize',return_value=([
                {'frame':'refine-0001.png','seconds':37554,'text':'10:25:54'}
            ],[],[])):
                ocr.refine_time(Path(root)/'clip.mp4',Path(root),['ffmpeg'],result,76)
            self.assertEqual({row['seconds'] for row in result['times']},{37553,37554})

    def test_coarse_and_refinement_must_have_different_decoded_pixels(self):
        for colors,expected in [(['red','red'],1),(['blue'],2),(['red','blue'],2)]:
            with self.subTest(colors=colors), tempfile.TemporaryDirectory() as root:
                root=Path(root)
                Image.new('RGB',(16,16),'red').save(root/'main-0021.png')
                for index,color in enumerate(colors,1):
                    Image.new('RGB',(16,16),color).save(root/f'refine-{index:04}.png')
                result=self.result()
                def recognize(file,frame,**options):
                    return ([{'frame':frame,'seconds':37553,'text':'10:25:53','confidence':95}],[],[])
                with patch.object(ocr,'run'), patch.object(ocr,'recognize',side_effect=recognize):
                    ocr.refine_time(root/'clip.mp4',root,['ffmpeg'],result,76)
                self.assertEqual(len(result['times']),expected)

    def test_different_refinement_pixels_with_conflicting_time_still_require_review(self):
        with tempfile.TemporaryDirectory() as root:
            root=Path(root)
            Image.new('RGB',(16,16),'red').save(root/'main-0021.png')
            Image.new('RGB',(16,16),'blue').save(root/'refine-0001.png')
            result=self.result()
            with patch.object(ocr,'run'), patch.object(ocr,'recognize',return_value=([
                {'frame':'refine-0001.png','seconds':37554,'text':'10:25:54'}
            ],[],[])):
                ocr.refine_time(root/'clip.mp4',root,['ffmpeg'],result,76)
            self.assertEqual({row['seconds'] for row in result['times']},{37553,37554})

    def test_decoder_failure_preserves_the_original_report(self):
        with tempfile.TemporaryDirectory() as root:
            result=self.result();before=list(result['times'])
            with patch.object(ocr,'run',side_effect=ocr.subprocess.TimeoutExpired('ffmpeg',30)):
                ocr.refine_time(Path(root)/'clip.mp4',Path(root),['ffmpeg'],result,76)
            self.assertEqual(result['times'],before)
            self.assertEqual(result['timeRefinement'],{'error':'unavailable'})

    @unittest.skipUnless(shutil.which('ffmpeg'),'FFmpeg required for original-frame selection regression')
    def test_low_fps_video_never_manufactures_multiple_confirmations(self):
        with tempfile.TemporaryDirectory() as root:
            root=Path(root);video=root/'slow.mp4'
            ocr.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-loop','1','-framerate','1',
                '-i',str(FIXTURES/'game-title.png'),'-t','2','-vf','scale=320:180',
                '-c:v','libx264','-pix_fmt','yuv420p',str(video)],timeout=30)
            result=self.result([{'frame':'main-0001.png','seconds':37553,'text':'10:25:53'}])
            def recognize(file,frame,**options):
                return ([{'frame':frame,'seconds':37553,'text':'10:25:53'}],[],[])
            common=['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-threads','1','-protocol_whitelist','file,pipe','-f','mov']
            with patch.object(ocr,'recognize',side_effect=recognize):
                ocr.refine_time(video,root,common,result,2)
            self.assertEqual(len(list(root.glob('refine-*.png'))),1)
            self.assertEqual(len(result['times']),1)


class BadgeWorkBudgetRegression(unittest.TestCase):
    def test_shortcut_stops_repeated_badge_matching_after_two_frames_but_reads_every_time(self):
        calls=[]
        def recognize(image,frame,*,inspect_badges=True):
            calls.append(inspect_badges)
            seconds=3547 if frame=='third' else 3546
            return ([{'frame':frame,'seconds':seconds}],[],[{'frame':frame}] if inspect_badges else [])
        with patch.object(ocr,'recognize',side_effect=recognize):
            result=ocr.analyze_images([(name,Path(name)) for name in ['first','second','third']],kind='shortcut')
        self.assertEqual(calls,[True,True,False])
        self.assertEqual(len(result['loadingBadgeFrames']),2)
        self.assertEqual([row['seconds'] for row in result['times']],[3546,3546,3547])

    def test_hall_keeps_checking_until_main_badge_has_two_independent_frames(self):
        calls=[]
        def recognize(image,frame,*,inspect_badges=True):
            calls.append(inspect_badges)
            clear=[{'frame':frame}] if inspect_badges and frame in ['third','fourth'] else []
            return ([{'frame':frame,'seconds':3546}],clear,[{'frame':frame}] if inspect_badges else [])
        with patch.object(ocr,'recognize',side_effect=recognize):
            result=ocr.analyze_images([(name,Path(name)) for name in ['first','second','third','fourth','fifth']],kind='record')
        self.assertEqual(calls,[True,True,True,True,False])
        self.assertEqual(len(result['clearBadgeFrames']),2);self.assertEqual(len(result['times']),5)

    def test_duplicate_badge_observations_do_not_end_image_checks(self):
        calls=[]
        def recognize(image,frame,*,inspect_badges=True):
            calls.append(inspect_badges);return ([],[],[{'frame':'same-source-frame'}])
        with patch.object(ocr,'recognize',side_effect=recognize):
            ocr.analyze_images([(str(i),Path(str(i))) for i in range(3)],kind='shortcut')
        self.assertEqual(calls,[True,True,True])

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for real time OCR regression')
    def test_skipping_proven_badges_keeps_real_result_time_recognition(self):
        helper=OCRRegression()
        with tempfile.TemporaryDirectory() as root:
            image=helper.frame(root,time='time-54834.png')
            with patch.object(ocr,'match_badges',side_effect=AssertionError('badge already proven')):
                times,clear,loading=ocr.recognize(image,'later-result',inspect_badges=False)
            self.assertEqual([row['seconds'] for row in times],[20914]);self.assertEqual((clear,loading),([],[]))

    def test_proven_badges_do_not_trigger_menu_text_or_fullscreen_ocr(self):
        with tempfile.TemporaryDirectory() as root:
            image=Image.new('RGB',(1600,900),'white')
            ImageDraw.Draw(image).rectangle((120,35,1480,72),fill='#000080')
            with Image.open(FIXTURES/'game-title.png') as title: image.paste(title,(120,36))
            file=Path(root)/'menu.png';image.save(file)
            title={'text':'FINAL TALES QUEST ver1.0.0','confidence':90,'x':.08}
            reads=[]
            def lines(*args,**kwargs):
                reads.append(kwargs.get('title',False));return [title] if kwargs.get('title') else []
            with patch.object(ocr,'lines',side_effect=lines), patch.object(ocr,'match_badges',side_effect=AssertionError('already proven')):
                self.assertEqual(ocr.recognize(file,'menu',inspect_badges=False),([],[],[]))
            self.assertTrue(reads);self.assertTrue(all(reads))

    def test_result_clock_without_sparse_label_retries_fullscreen_even_when_badges_are_proven(self):
        with tempfile.TemporaryDirectory() as root:
            image=OCRRegression().frame(root,time='time-54834.png')
            title={'text':'FINAL TALES QUEST ver1.0.0','confidence':90,'x':.08}
            clock={'text':'5:48:34','confidence':90,'x':.5,'y':.6,'width':.2,'height':.04}
            label={'text':'Loading에 쓴 시간','confidence':90,'x':.5,'y':.5,'width':.2,'height':.04}
            full_reads=[]
            def lines(*args,**kwargs):
                if kwargs.get('title'): return [title]
                if len(args)==1: full_reads.append(True);return [label,clock]
                return [clock] if args[1]==(.35,.12,.95,.98) else []
            with patch.object(ocr,'lines',side_effect=lines), patch.object(ocr,'numeric_time',return_value={'seconds':20914,'text':'5:48:34','confidence':95,'passes':3}):
                times,_,_=ocr.recognize(image,'time',inspect_badges=False)
            self.assertEqual([row['seconds'] for row in times],[20914]);self.assertEqual(len(full_reads),1)

class CreditLogoRegression(unittest.TestCase):
    def logo_frame(self,root,kind):
        file=OCRRegression().frame(root,title=False)
        with Image.open(file) as source:
            image=source.copy()
        with Image.open(FIXTURES/f'credit-{kind}.png') as crop:
            image.paste(crop,(510,425) if kind=='wordmark' else (285,300))
        image.save(file);return file

    def test_color_logo_matches_real_independent_clip_but_not_rearranged_logo(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.logo_frame(root,'color')
            self.assertEqual(ocr.detect_credit_logo(image,{'ocr':0,'color':0},'color')['kind'],'color')
            with Image.open(image) as source:
                altered=source.copy();crop=altered.crop((285,300,1320,565))
                altered.paste(crop.transpose(Image.Transpose.FLIP_LEFT_RIGHT),(285,300));altered.save(image)
            self.assertIsNone(ocr.detect_credit_logo(image,{'ocr':0,'color':0},'color'))

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for credit wordmark OCR')
    def test_wordmark_requires_complete_title_in_body(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.logo_frame(root,'wordmark')
            hit=ocr.detect_credit_logo(image,{'ocr':0,'color':0},'wordmark')
            self.assertEqual(hit['kind'],'wordmark');self.assertGreaterEqual(hit['confidence'],85)
            image=OCRRegression().frame(root,title=True)
            self.assertIsNone(ocr.detect_credit_logo(image,{'ocr':0,'color':0},'wordmark'))

    def test_wordmark_rejects_partial_low_confidence_and_unrelated_names(self):
        with tempfile.TemporaryDirectory() as root:
            image=self.logo_frame(root,'wordmark')
            for text,confidence in [('TALES QUEST',95),('FINAL TALES QUEST',60),('OTHER GAME TITLE',99)]:
                with self.subTest(text=text),patch.object(ocr,'lines',return_value=[{'text':text,'confidence':confidence}]):
                    self.assertIsNone(ocr.detect_credit_logo(image,{'ocr':0,'color':0},'wordmark'))

    def context(self):
        return {'window':(1600,900,35,72),'rightEdge':148}

    def recovery(self,root,*,one=False,duplicate=False,broken=False,distant=False,mixed=False,conflict=False):
        path=OCRRegression().frame(root,time='time-54834.png',title=False)
        result_path=Path(root)/'result.png';shutil.copyfile(path,result_path)
        path=OCRRegression().frame(root,title=False)
        logo_path=Path(root)/'logo.png';shutil.copyfile(path,logo_path)
        contexts={f'main-{i:04}.png':self.context() for i in range(1,23)}
        if broken:contexts['main-0009.png']={}
        targets=(21,22) if distant else (11,12)
        images=[(f'main-{i:04}.png',logo_path if i<3 else result_path) for i in (1,2,*targets)]
        hits=[{'kind':'wordmark','confidence':95}]
        hits.append(None if one else {'kind':'color' if mixed else 'wordmark','confidence':95})
        result={'times':[],'frameCount':4}
        def detect(image,*args):return hits.pop(0) if image==logo_path else None
        def read(image,frame,**options):
            seconds=20915 if conflict and frame.endswith('0012.png') else 20914
            return ([{'frame':frame,'seconds':seconds}],[],[])
        with patch.object(ocr,'detect_credit_logo',side_effect=detect),patch.object(ocr,'frame_signature',side_effect=[b'a',b'a' if duplicate else b'b']),patch.object(ocr,'recognize',side_effect=read):
            ocr.recover_credit_times(images,contexts,result)
        return result

    def test_two_distinct_same_kind_logos_recover_all_nearby_result_frames(self):
        with tempfile.TemporaryDirectory() as root:
            result=self.recovery(root)
            self.assertEqual([row['seconds'] for row in result['times']],[20914,20914])
            self.assertEqual(result['creditLogoRecovery']['inspectedFrames'],2)

    def test_single_duplicate_mixed_distant_or_disconnected_logos_never_recover(self):
        with tempfile.TemporaryDirectory() as root:
            for option in ('one','duplicate','mixed','distant','broken'):
                with self.subTest(option=option):self.assertEqual(self.recovery(root,**{option:True})['times'],[])

    def test_later_conflicting_result_is_not_hidden(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual({row['seconds'] for row in self.recovery(root,conflict=True)['times']},{20914,20915})

    def test_success_or_existing_conflict_skips_all_logo_work(self):
        for times in ([{'frame':'a','seconds':1},{'frame':'b','seconds':1}],[{'frame':'a','seconds':1},{'frame':'b','seconds':2}]):
            result={'times':times,'frameCount':2}
            with patch.object(ocr.logos,'preview',side_effect=AssertionError('unnecessary work')):
                ocr.recover_credit_times([('main-0001.png',Path('unused'))],{},result)
            self.assertNotIn('creditLogoRecovery',result)

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for recovered result time OCR')
    def test_logo_fallback_reads_real_time_but_never_establishes_badges(self):
        with tempfile.TemporaryDirectory() as root:
            image=OCRRegression().frame(root,time='time-54834.png',badge='badges-two.png',title=False)
            pair=[{'frame':name,'kind':'wordmark'} for name in ('a','b')]
            with patch.object(ocr,'game_anchor',side_effect=AssertionError('trusted bounded logo pair')),patch.object(ocr,'match_badges',side_effect=AssertionError('logos cannot prove badges')):
                times,clear,loading=ocr.recognize(image,'result',inspect_badges=False,credit_logos=pair)
            self.assertEqual([row['seconds'] for row in times],[20914]);self.assertEqual((clear,loading),([],[]))
            self.assertEqual(times[0]['anchorSource'],'credits-logo');self.assertEqual(times[0]['anchorFrames'],['a','b'])

    def test_refinement_requires_distinct_decoded_pixels_and_matching_window(self):
        with tempfile.TemporaryDirectory() as root:
            result_path=Path(root)/'time.png'
            shutil.copyfile(OCRRegression().frame(root,time='time-54834.png',title=False),result_path)
            logo=Path(root)/'logo.png';shutil.copyfile(OCRRegression().frame(root,title=False),logo)
            extra=Path(root)/'extra.png';shutil.copyfile(logo,extra)
            images=[('main-0001.png',logo),('main-0011.png',result_path)]
            contexts={f'main-{i:04}.png':self.context() for i in range(1,12)}
            hit={'kind':'wordmark','confidence':95}
            def detect(image,*args):return hit if image!=result_path else None
            def anchor(image,context):context.update(self.context());return False
            for signature,valid in ((b'a',False),(b'b',True)):
                result={'times':[],'frameCount':2}
                with patch.object(ocr,'detect_credit_logo',side_effect=detect),patch.object(ocr,'frame_signature',side_effect=[b'a',signature]),patch.object(ocr,'game_anchor',side_effect=anchor),patch.object(ocr,'recognize',return_value=([{'frame':'main-0011.png','seconds':20914}],[],[])):
                    ocr.recover_credit_times(images,contexts,result,refiner=lambda hit:[('credit-0001-0001.png',extra)])
                self.assertEqual(bool(result['times']),valid)

    @unittest.skipUnless(shutil.which('ffmpeg'),'FFmpeg required for credit original-frame extraction')
    def test_credit_refinement_decodes_the_actual_coarse_bucket(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);video=root/'logo.mp4'
            ocr.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-loop','1','-framerate','10',
                '-i',str(FIXTURES/'credit-wordmark.png'),'-t','1','-vf','scale=640:180',
                '-c:v','libx264','-crf','0','-pix_fmt','yuv420p',str(video)],timeout=30)
            common=['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-threads','1','-protocol_whitelist','file,pipe','-f','mov']
            frames=ocr.refine_credit_logo(video,root,common,{'index':1})
            self.assertGreaterEqual(len(frames),2);self.assertLessEqual(len(frames),4)
            # A static video still cannot turn identical decoded pixels into two proofs.
            self.assertEqual(len({ocr.frame_signature(path) for _,path in frames}),1)

    def test_too_many_result_candidates_are_not_partially_approved(self):
        with tempfile.TemporaryDirectory() as root:
            path=OCRRegression().frame(root,time='time-54834.png',title=False)
            images=[(f'main-{i:04}.png',path) for i in range(1,14)]
            contexts={name:self.context() for name,_ in images};result={'times':[],'frameCount':13}
            with patch.object(ocr,'detect_credit_logo',side_effect=AssertionError('partial scan forbidden')):
                ocr.recover_credit_times(images,contexts,result)
            self.assertEqual(result['times'],[])

    def test_layout_requires_same_dimensions_title_band_and_right_edge(self):
        first=self.context()
        for change in ({'window':(1600,900,45,82)},{'window':(1280,720,35,72)},{'rightEdge':140},{}):
            other={**first,**change} if change else {}
            self.assertFalse(ocr.same_window(first,other))

class ResultLabelAndRawLineRegression(unittest.TestCase):
    def numeric_label(self):
        return {'text':'Loading에 쓴 시간','confidence':90,'x':794/1600,'y':420/900,'width':308/1600,'height':53/900}

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for pixel-font 1/7 regression')
    def test_invalid_seventy_seven_minutes_is_reread_without_digit_substitution(self):
        with tempfile.TemporaryDirectory() as root:
            image=OCRRegression().frame(root,time='time-21710.png')
            result=ocr.numeric_time(image,self.numeric_label())
            self.assertEqual(result['seconds'],8230);self.assertEqual(result['digitSegmentation'],'raw-line')
            self.assertGreaterEqual(result['passes'],2);self.assertGreaterEqual(result['confidence'],85)

    @unittest.skipUnless(shutil.which('tesseract'),'Tesseract required for weak Korean label regression')
    def test_weak_result_label_is_confirmed_without_moving_the_numeric_crop(self):
        with tempfile.TemporaryDirectory() as root:
            image=OCRRegression().frame(root,time='label-21710.png')
            label={'text':'Loading 0] 쓴 시간','confidence':48.6,'x':795/1600,'y':421/900,'width':304/1600,'height':53/900}
            result=ocr.confirm_time_label(image,label)
            self.assertIsNotNone(result);self.assertGreaterEqual(result['confidence'],70)
            self.assertEqual(result['originalConfidence'],48.6)
            for key in ('x','y','width','height'):self.assertEqual(result[key],label[key])
            self.assertEqual(ocr.numeric_time(image,result)['seconds'],8230)

    def test_label_retry_cannot_promote_low_confidence_or_other_labels(self):
        label=self.numeric_label()
        for text,confidence in [('Loading에 쓴 시간',69),('Loading 중 클릭 횟수',99),('2:17:10',99)]:
            with self.subTest(text=text),patch.object(ocr,'lines',return_value=[{'text':text,'confidence':confidence}]):
                self.assertIsNone(ocr.confirm_time_label('unused',label))

    def raw_result(self,root,raw,primary=None):
        image=OCRRegression().frame(root,time='time-21710.png');votes=iter(raw)
        def read(image,file,*,psm=7):
            return next(votes) if psm==13 else primary
        with patch.object(ocr,'read_digits',side_effect=read):
            return ocr.numeric_time(image,self.numeric_label())

    def test_raw_line_needs_consensus_confidence_and_no_disagreement(self):
        good={'seconds':8230,'text':'2:17:10','confidence':91}
        other={**good,'seconds':8290,'text':'2:18:10'}
        weak={**good,'confidence':72}
        with tempfile.TemporaryDirectory() as root:
            for votes,accepted in [([good,None,None],False),([weak,weak,None],False),([good,good,other],False),([good,good,None],True)]:
                with self.subTest(votes=votes):
                    self.assertEqual(self.raw_result(root,votes) is not None,accepted)

    def test_existing_valid_but_uncertain_time_never_uses_raw_line_to_override_it(self):
        weak={'seconds':8230,'text':'2:17:10','confidence':72}
        with tempfile.TemporaryDirectory() as root:
            # No raw votes are provided: any raw-line call would fail this test.
            self.assertIsNone(self.raw_result(root,[],primary=weak))

class ReviewPreviewRegression(unittest.TestCase):
    def test_previews_crop_game_ui_and_do_not_modify_approval_observations(self):
        from nowloading_previews import review_previews
        import base64,io,copy
        with tempfile.TemporaryDirectory() as root:
            root=Path(root);image=Image.new('RGB',(1600,900),'red')
            ImageDraw.Draw(image).rectangle((800,450,1200,720),fill='green');image.save(root/'main-0001.png')
            result={'times':[{'frame':'main-0001.png','seconds':3600,'confidence':90,'previewBox':(.5,.5,.75,.8)}],'clearBadgeFrames':[],'loadingBadgeFrames':[]}
            before=copy.deepcopy(result);previews=review_previews(root,result)
            self.assertEqual(result,before);self.assertEqual(len(previews),1);self.assertTrue(previews[0]['recognized'])
            with Image.open(io.BytesIO(base64.b64decode(previews[0]['data']))) as crop:
                self.assertEqual(crop.size,(400,270));self.assertGreater(crop.getpixel((200,100))[1],100);self.assertLess(crop.getpixel((200,100))[0],20)

    def test_conflicting_times_are_shown_before_duplicate_readings_and_images_are_bounded(self):
        from nowloading_previews import review_previews
        import base64,io
        with tempfile.TemporaryDirectory() as root:
            root=Path(root)
            for i in range(1,6):Image.new('RGB',(1600,900),'white').save(root/f'main-{i:04}.png')
            result={'times':[{'frame':f'main-{i:04}.png','seconds':time,'confidence':100-i} for i,time in [(1,60),(2,60),(3,61)]], 'clearBadgeFrames':[{'frame':'main-0004.png'}],'loadingBadgeFrames':[{'frame':'main-0005.png'}]}
            previews=review_previews(root,result);self.assertEqual(len(previews),4);self.assertEqual([row['frame'] for row in previews[:2]],['main-0001.png','main-0003.png'])
            for row in previews:
                data=base64.b64decode(row['data']);self.assertLessEqual(len(data),160*1024)
                with Image.open(io.BytesIO(data)) as image:self.assertLessEqual(image.width,960);self.assertLessEqual(image.height,540)

    def test_unknown_time_is_explicitly_a_candidate_and_ending_updates_exclude_time(self):
        from nowloading_previews import review_previews
        with tempfile.TemporaryDirectory() as root:
            root=Path(root);Image.new('RGB',(1600,900),'black').save(root/'main-0001.png')
            result={'times':[],'clearBadgeFrames':[],'loadingBadgeFrames':[]}
            contexts={'main-0001.png':{'timePreview':(.5,.5,.75,.8)}}
            images=review_previews(root,result,contexts=contexts);self.assertEqual(len(images),1);self.assertFalse(images[0]['recognized'])
            self.assertEqual(review_previews(root,result,'ending',contexts),[])
            self.assertEqual(review_previews(root,{'times':[{'frame':'../../secret.png'}]}),[])

if __name__=='__main__': unittest.main()
