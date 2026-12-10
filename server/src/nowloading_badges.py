"""Conservative image matching for Loading clocks and the main-game hero badge."""
from pathlib import Path
import numpy as np
from PIL import Image

ROOT=Path(__file__).with_name('badge-templates')
TEMPLATES={name:[Image.open(file).convert('RGB') for file in sorted(ROOT.glob(name+'*.png'))]
           for name in ('loading','main-clear')}
YY,XX=np.ogrid[:28,:28]
MASK=(XX-13.5)**2+(YY-13.5)**2<12.5**2
POINTS=[(y,x) for y in range(1,7) for x in range(1,7) if (x-3.5)**2+(y-3.5)**2<10]

def candidates(image, template):
    pixels=np.asarray(image,dtype=np.int16)
    height,width=pixels.shape[:2]
    reference=np.asarray(template.resize((28,28),Image.Resampling.BILINEAR),dtype=np.float32)[MASK]/255
    centered_reference=reference-reference.mean()
    reference_norm=np.linalg.norm(centered_reference)
    hits=[]
    for size in (18,20,22,24,26,28,30,32,36,40,44):
        if size>=min(height,width): continue
        ref=np.asarray(template.resize((size,size),Image.Resampling.BILINEAR),dtype=np.int16)
        score=np.zeros(((height-size)//2+1,(width-size)//2+1),dtype=np.float32)
        for y,x in POINTS:
            dy,dx=int((y+.5)*size/8),int((x+.5)*size/8)
            sample=pixels[dy:height-size+dy+1:2,dx:width-size+dx+1:2]
            score+=np.abs(sample-ref[dy,dx]).mean(axis=2)
        score/=len(POINTS)*255
        for flat in np.argpartition(score.ravel(),min(3,score.size-1))[:3]:
            coarse_y,coarse_x=np.unravel_index(flat,score.shape)
            if score[coarse_y,coarse_x]>.18: continue
            for dy in (-1,0,1):
                for dx in (-1,0,1):
                    x,y=int(coarse_x*2+dx),int(coarse_y*2+dy)
                    if x<0 or y<0 or x+size>width or y+size>height: continue
                    patch=np.asarray(image.crop((x,y,x+size,y+size)).resize((28,28),Image.Resampling.BILINEAR),dtype=np.float32)[MASK]/255
                    error=float(np.abs(patch-reference).mean())
                    centered_patch=patch-patch.mean()
                    correlation=float(np.sum(centered_patch*centered_reference)/(np.linalg.norm(centered_patch)*reference_norm+1e-9))
                    hits.append({'error':error,'correlation':correlation,'x':x,'y':y,'size':size})
    return hits

def match_badges(path, debug=False):
    with Image.open(path) as source:
        normalized=source.convert('RGB').resize((1280,round(1280*source.height/source.width)),Image.Resampling.BILINEAR)
    width,height=normalized.size
    left,top,right,bottom=int(width*.62),int(height*.075),int(width*.97),int(height*.29)
    region=normalized.crop((left,top,right,bottom))
    pixels=np.asarray(region,dtype=np.int16)
    red,green,blue=pixels[:,:,0],pixels[:,:,1],pixels[:,:,2]
    if np.count_nonzero((red>160)&(green>145)&(blue<120))<8 or np.count_nonzero((blue>100)&(blue>red+40)&(blue>green+20))<20:
        return {'loading':False,'mainClear':False}
    found={name:sorted([hit for template in templates for hit in candidates(region,template)],key=lambda item:item['error'])
           for name,templates in TEMPLATES.items()}
    qualified={name:[hit for hit in rows if hit['error']<=.115 and hit['correlation']>=.83] for name,rows in found.items()}
    loading=qualified['loading']
    pairs=[(clock,hero) for clock in loading for hero in qualified['main-clear']
           if .018*width<=hero['x']-clock['x']<=.075*width and abs(hero['y']-clock['y'])<=8 and abs(hero['size']-clock['size'])<=6]
    result={'loading':bool(loading),'mainClear':bool(pairs)}
    if loading: result['loadingConfidence']=round((1-loading[0]['error'])*100,1)
    if pairs: result['mainConfidence']=round((1-pairs[0][1]['error'])*100,1)
    if debug: result['best']={name:rows[:2] for name,rows in found.items()}
    return result
