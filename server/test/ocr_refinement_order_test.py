"""Time recovery order must preserve all independent observations and fallback rules."""
from pathlib import Path
import sys,unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src'))
import nowloading_ocr as ocr

class RefinementOrderRegression(unittest.TestCase):
    def call(self,result):
        ocr.recover_video_times(Path('clip.mp4'),Path('.'),[],[],{},result,112)
    def result(self,times=None):
        return {'times':times or [],'clearBadgeFrames':[],'loadingBadgeFrames':[],'frameCount':76}
    def test_independent_refinement_prevents_unnecessary_credit_logo_search(self):
        result=self.result([{'frame':'main-0036.png','seconds':11685}]);order=[]
        def refine(*args):
            order.append('refine');result['times'].append({'frame':'refine-0001.png','seconds':11685});result['timeRefinement']={'inspectedFrames':1}
        original=ocr.recover_credit_times
        def credits(*args,**kwargs):order.append('credits');return original(*args,**kwargs)
        with patch.object(ocr,'refine_time',side_effect=refine) as refined,patch.object(ocr,'recover_credit_times',side_effect=credits),patch.object(ocr,'detect_credit_logo') as logos:
            self.call(result)
        self.assertEqual(order,['refine','credits']);self.assertEqual(refined.call_count,1);logos.assert_not_called()
        self.assertEqual({row['frame'] for row in result['times']},{'main-0036.png','refine-0001.png'})
    def test_credit_fallback_can_establish_first_observation_and_refine_it(self):
        result=self.result();order=[]
        def refine(*args):
            order.append(('refine',len(result['times'])))
            if result['times']:result['times'].append({'frame':'refine-0001.png','seconds':11685});result['timeRefinement']={'inspectedFrames':1}
        def credits(*args,**kwargs):order.append(('credits',len(result['times'])));result['times'].append({'frame':'main-0036.png','seconds':11685})
        with patch.object(ocr,'refine_time',side_effect=refine),patch.object(ocr,'recover_credit_times',side_effect=credits):self.call(result)
        self.assertEqual(order,[('refine',0),('credits',0),('refine',1)]);self.assertEqual(len(result['times']),2)
    def test_failed_refinement_is_not_retried_or_treated_as_a_second_frame(self):
        result=self.result([{'frame':'main-0036.png','seconds':11685}])
        def fail(*args):result['timeRefinement']={'error':'unavailable'}
        with patch.object(ocr,'refine_time',side_effect=fail) as refined:self.call(result)
        self.assertEqual(refined.call_count,1);self.assertEqual(len(result['times']),1)
    def test_existing_conflicting_times_never_trigger_recovery_or_disappear(self):
        result=self.result([{'frame':'main-0036.png','seconds':11685},{'frame':'main-0037.png','seconds':11686}]);before=list(result['times'])
        with patch.object(ocr,'run') as run,patch.object(ocr,'detect_credit_logo') as logos:self.call(result)
        self.assertEqual(result['times'],before);run.assert_not_called();logos.assert_not_called()
    def test_credit_recovery_keeps_conflicts_after_a_failed_first_refinement(self):
        result=self.result([{'frame':'main-0036.png','seconds':11685}])
        def fail(*args):result['timeRefinement']={'error':'unavailable'}
        def credits(*args,**kwargs):result['times'].append({'frame':'main-0037.png','seconds':11686})
        with patch.object(ocr,'refine_time',side_effect=fail) as refined,patch.object(ocr,'recover_credit_times',side_effect=credits):self.call(result)
        self.assertEqual(refined.call_count,1);self.assertEqual({row['seconds'] for row in result['times']},{11685,11686})

if __name__=='__main__':unittest.main()
