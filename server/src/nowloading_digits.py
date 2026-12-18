"""Optional, offline recognition-only OCR for one already-located result time line."""
import os,re,unicodedata
from functools import lru_cache
from pathlib import Path
import numpy as np
from PIL import ImageOps

@lru_cache(maxsize=1)
def engine():
    import onnxruntime
    onnxruntime.disable_telemetry_events()
    import rapidocr_onnxruntime as package
    from rapidocr_onnxruntime.ch_ppocr_rec import TextRecognizer
    from rapidocr_onnxruntime.utils import read_yaml,update_model_path
    config=update_model_path(read_yaml(Path(package.__file__).with_name('config.yaml')))['Rec']
    config.update(intra_op_num_threads=1,inter_op_num_threads=1,use_cuda=False,use_dml=False)
    return TextRecognizer(config)

def parse_time(text):
    text=unicodedata.normalize('NFKC',text).strip()
    match=re.fullmatch(r'(\d{1,3}):([0-5]\d):([0-5]\d)',text)
    if not match:return None
    hours,minutes,seconds=map(int,match.groups());total=hours*3600+minutes*60+seconds
    return {'seconds':total,'text':f'{hours}:{minutes:02}:{seconds:02}'} if total>0 else None

def read_time(crop):
    if os.environ.get('NOWLOADING_RAPID_DIGITS')!='1':return None
    # No detector, orientation model, URLs or submitted time is supplied to this engine.
    gray=ImageOps.expand(crop.convert('L'),border=12,fill=0).convert('RGB')
    try:rows,_=engine()([np.asarray(gray),np.asarray(ImageOps.invert(gray))])
    except (ImportError,OSError,RuntimeError,ValueError):return None
    if not isinstance(rows,(list,tuple)) or len(rows)!=2:return None
    parsed=[]
    for row in rows:
        if not isinstance(row,(list,tuple)) or len(row)!=2:return None
        text,score=row
        if not isinstance(text,str) or not isinstance(score,(int,float,np.floating)) or not .98<=score<=1:return None
        value=parse_time(text)
        if value is None:return None
        parsed.append({**value,'confidence':round(float(score)*100,1)})
    if parsed[0]['seconds']!=parsed[1]['seconds']:return {'ambiguous':True}
    return {**min(parsed,key=lambda row:row['confidence']),'source':'rapidocr','passes':2}
