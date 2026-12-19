"""Candidate-first scans preserve every possible time conflict and fail closed on budgets."""
from pathlib import Path
import sys,tempfile,unittest
from unittest.mock import patch
from PIL import Image
sys.path[:0]=[str(Path(__file__).resolve().parents[1]/'src'),str(Path(__file__).resolve().parent)]
import nowloading_ocr as ocr
import ocr_regression_test as regression

class PhaseScanRegression(unittest.TestCase):
    def scan(self,names,hints,recognize,recover=None,budget=None):
        def geometry(image,context,**options):
            self.assertTrue(options.get('geometry_only'));context.update(window=(1600,900,30,60),rightEdge=150)
            return False
        with patch.object(ocr,'frame_hints',side_effect=lambda image:hints[str(image)]),patch.object(ocr,'game_anchor',side_effect=geometry),patch.object(ocr,'recognize',side_effect=recognize),patch.object(ocr,'recover_video_times',side_effect=recover),patch.object(ocr,'budget_exhausted',side_effect=budget or (lambda result:False)):
            return ocr.analyze_evidence(Path('clip.mp4'),Path('.'),[],[(name,Path(name)) for name in names],'record',120)[0]

    def hint(self,*,time=False,badges=False,priority=0):return {'time':time,'badges':badges,'menuPriority':priority}
    def clock(self,frame,seconds=10):return {'frame':frame,'seconds':seconds,'confidence':99}

    def test_all_time_candidates_are_checked_before_positive_badge_early_stop(self):
        names=['first','menu1','irrelevant','late-conflict','second','menu2','menu3'];calls=[]
        hints={name:self.hint(time=name in ('first','late-conflict','second'),badges=name.startswith('menu'),priority=4-int(name[-1]) if name.startswith('menu') else 0) for name in names}
        def read(image,frame,**options):
            calls.append((frame,options['inspect_badges']))
            if not options['inspect_badges']:return [self.clock(frame,11 if frame=='late-conflict' else 10)],[],[]
            return [],[{'frame':frame}],[]
        result=self.scan(names,hints,read)
        self.assertEqual(calls,[('first',False),('late-conflict',False),('second',False),('menu1',True),('menu2',True)])
        self.assertEqual({row['seconds'] for row in result['times']},{10,11})
        self.assertEqual(len(result['clearBadgeFrames']),2);self.assertNotIn('incompleteScan',result)

    def test_one_time_is_refined_before_badge_search(self):
        names=['main-0036.png','menu1','menu2'];calls=[]
        hints={name:self.hint(time=name.startswith('main'),badges=name.startswith('menu'),priority=1) for name in names}
        def read(image,frame,**options):
            calls.append('badges' if options['inspect_badges'] else 'time')
            return ([],[{'frame':frame}],[]) if options['inspect_badges'] else ([self.clock(frame)],[],[])
        def recover(video,root,common,images,contexts,result,duration):
            calls.append('refine');result['times'].append(self.clock('refine-0001.png'))
        result=self.scan(names,hints,read,recover)
        self.assertEqual(calls,['time','refine','badges','badges'])
        self.assertEqual(len({row['frame'] for row in result['times']}),2)

    def test_unread_time_candidate_blocks_completion_even_when_other_proof_would_match(self):
        names=['first','unread','menu'];hints={name:self.hint(time=name!='menu',badges=name=='menu') for name in names};calls=[]
        def read(image,frame,**options):calls.append(frame);return [self.clock(frame)],[],[]
        def budget(result):
            if result['times']:result['incompleteScan']=True;return True
            return False
        result=self.scan(names,hints,read,budget=budget)
        self.assertEqual(calls,['first']);self.assertTrue(result['incompleteScan']);self.assertEqual(result['clearBadgeFrames'],[])

    def test_repeated_frame_cannot_manufacture_time_proof_and_its_conflict_is_retained(self):
        hints={'shared':self.hint(time=True,badges=True)}
        def read(image,frame,**options):return [self.clock(frame,11 if options['inspect_badges'] else 10)],[{'frame':frame}],[]
        result=self.scan(['shared'],hints,read)
        self.assertEqual({row['seconds'] for row in result['times']},{10,11})
        self.assertEqual(len({row['frame'] for row in result['times']}),1)

    def test_geometry_only_context_never_becomes_verified_game_identity(self):
        with tempfile.TemporaryDirectory() as root:
            frame=regression.OCRRegression().frame(root);context={}
            with patch.object(ocr,'lines',side_effect=AssertionError('no title OCR')),patch.object(ocr.logos,'menu_logo',side_effect=AssertionError('no logo proof')):
                self.assertFalse(ocr.game_anchor(frame,context,geometry_only=True))
            self.assertIn('window',context);self.assertIn('rightEdge',context);self.assertNotIn('verified',context)

    def test_result_hint_requires_the_existing_label_number_layout(self):
        with tempfile.TemporaryDirectory() as root:
            valid=regression.OCRRegression().frame(root,time='time-54834.png')
            self.assertTrue(ocr.frame_hints(valid)['time'])
            missing=regression.OCRRegression().frame(root,time='time-54834.png',remove_label=True)
            self.assertFalse(ocr.frame_hints(missing)['time'])

    def test_numeric_ocr_never_uses_tooltip_text_outside_a_result_layout(self):
        with tempfile.TemporaryDirectory() as root:
            frame=regression.OCRRegression().frame(root)
            label={'text':'Loading에 쓴 시간','confidence':99,'x':.5,'y':.2,'width':.2,'height':.04}
            with patch.object(ocr,'game_anchor',return_value=True),patch.object(ocr,'match_badges',return_value={'loading':False,'mainClear':False}),patch.object(ocr,'lines',return_value=[label]),patch.object(ocr,'numeric_time',side_effect=AssertionError('not a result layout')):
                times,_,_=ocr.recognize(frame,'unqualified')
            self.assertEqual(times,[])

if __name__=='__main__':unittest.main()
