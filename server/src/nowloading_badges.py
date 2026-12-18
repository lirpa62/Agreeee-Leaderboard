"""Conservative image matching for Loading clocks and the main-game hero badge."""
from pathlib import Path
import numpy as np
from PIL import Image

ROOT=Path(__file__).with_name('badge-templates')
TEMPLATES={name:[Image.open(file).convert('RGB') for file in sorted(ROOT.glob(name+'*.png')) if 'portrait' not in file.stem]
           for name in ('loading','main-clear','true-ending')}
PORTRAIT_TEMPLATES={name:[Image.open(file).convert('RGB') for file in sorted(ROOT.glob(name+'-portrait*.png'))] for name in ('loading','main-clear')}
YY,XX=np.ogrid[:28,:28]
MASK=(XX-13.5)**2+(YY-13.5)**2<12.5**2
POINTS=[(y,x) for y in range(1,7) for x in range(1,7) if (x-3.5)**2+(y-3.5)**2<10]

def candidates(image, template, sizes=(18,20,22,24,26,28,30,32,36,40,44), *, mask=MASK, points=POINTS, limit=3):
    pixels=np.asarray(image,dtype=np.int16)
    height,width=pixels.shape[:2]
    reference=np.asarray(template.resize((28,28),Image.Resampling.BILINEAR),dtype=np.float32)[mask]/255
    centered_reference=reference-reference.mean()
    reference_norm=np.linalg.norm(centered_reference)
    hits=[]
    for size in sizes:
        if size>=min(height,width): continue
        ref=np.asarray(template.resize((size,size),Image.Resampling.BILINEAR),dtype=np.int16)
        score=np.zeros(((height-size)//2+1,(width-size)//2+1),dtype=np.float32)
        for y,x in points:
            dy,dx=int((y+.5)*size/8),int((x+.5)*size/8)
            sample=pixels[dy:height-size+dy+1:2,dx:width-size+dx+1:2]
            score+=np.abs(sample-ref[dy,dx]).mean(axis=2)
        score/=len(points)*255
        for flat in np.argpartition(score.ravel(),min(limit,score.size-1))[:limit]:
            coarse_y,coarse_x=np.unravel_index(flat,score.shape)
            if score[coarse_y,coarse_x]>.18: continue
            for dy in (-1,0,1):
                for dx in (-1,0,1):
                    x,y=int(coarse_x*2+dx),int(coarse_y*2+dy)
                    if x<0 or y<0 or x+size>width or y+size>height: continue
                    patch=np.asarray(image.crop((x,y,x+size,y+size)).resize((28,28),Image.Resampling.BILINEAR),dtype=np.float32)[mask]/255
                    error=float(np.abs(patch-reference).mean())
                    centered_patch=patch-patch.mean()
                    correlation=float(np.sum(centered_patch*centered_reference)/(np.linalg.norm(centered_patch)*reference_norm+1e-9))
                    hits.append({'error':error,'correlation':correlation,'x':x,'y':y,'size':size})
    return hits

PARTIAL_MASKS={
    'top':MASK & (YY>=11), 'bottom':MASK & (YY<17),
    'left':MASK & (XX>=11), 'right':MASK & (XX<17),
}

def partial_regions(region, sizes):
    """Bound partial search around the gold frame colors, retaining original pixels."""
    pixels=np.asarray(region,dtype=np.int16);height,width=pixels.shape[:2]
    red,green,blue=pixels[:,:,0],pixels[:,:,1],pixels[:,:,2]
    gold=(red>160)&(green>145)&(blue<120)
    ys,xs=np.where(gold)
    if not len(xs):return []
    # Any <=max(sizes) badge containing a seed fits inside this expansion.
    margin=max(sizes)
    return [(max(0,int(xs.min())-margin)//2*2,max(0,int(ys.min())-margin)//2*2,
        min(width,int(xs.max())+margin+1),min(height,int(ys.max())+margin+1))]

def partial_candidates(region, name, sizes):
    hits=[]
    for left,top,right,bottom in partial_regions(region,sizes):
        for hit in _partial_candidates(region.crop((left,top,right,bottom)),name,sizes):
            hits.append({**hit,'x':hit['x']+left,'y':hit['y']+top})
    return sorted(hits,key=lambda hit:hit['error'])

def _partial_candidates(region, name, sizes):
    """Nearly two thirds of a circular badge must independently identify its kind."""
    hits=[]
    for side,mask in PARTIAL_MASKS.items():
        points=[(y,x) for y,x in POINTS if mask[int((y+.5)*28/8),int((x+.5)*28/8)]]
        for template in TEMPLATES[name]:
            for hit in candidates(region,template,sizes,mask=mask,points=points,limit=6):
                # The clock retains distinctive gray spokes even under a translucent overlay.
                # Demand a much larger separation from every other badge in that case.
                error_limit,corr_limit,margin=(.15,.9,.10) if name=='loading' else (.09,.9,.045)
                if hit['error']>error_limit or hit['correlation']<corr_limit:continue
                x,y,size=hit['x'],hit['y'],hit['size']
                patch=np.asarray(region.crop((x,y,x+size,y+size)).resize((28,28),Image.Resampling.BILINEAR),dtype=np.float32)[mask]/255
                other_error=min(float(np.abs(patch-np.asarray(other.resize((28,28),Image.Resampling.BILINEAR),dtype=np.float32)[mask]/255).mean())
                    for other_name,templates in TEMPLATES.items() if other_name!=name for other in templates)
                # The visible part must distinguish this icon from every other badge.
                if other_error-hit['error']<margin:continue
                hits.append({**hit,'partial':side,'comparedFraction':round(float(mask.sum()/MASK.sum()),3)})
    return sorted(hits,key=lambda hit:hit['error'])

def match_badges(path, debug=False, include_ending=False):
    with Image.open(path) as source:
        normalized=source.convert('RGB').resize((1280,round(1280*source.height/source.width)),Image.Resampling.BILINEAR)
    width,height=normalized.size
    left,top,right,bottom=int(width*.62),int(height*.075),int(width*.97),int(height*.29)
    window_anchor=False
    if include_ending:
        # Portrait clips may put the game below large captions. Search the title bar
        # across the full height; recognition still requires all three known icons.
        preview=np.asarray(normalized.resize((160,height)),dtype=np.int16)
        blue=(preview[:,:,2]>preview[:,:,0]+40)&(preview[:,:,2]>preview[:,:,1]+30)&(preview[:,:,2]>80)
        active=np.count_nonzero(blue,axis=1)>80
        bands=[];start=None
        for y,on in enumerate(list(active)+[False]):
            if on and start is None:start=y
            if not on and start is not None:
                if 6<=y-start<=height*.12:bands.append((start,y))
                start=None
        if bands:
            # The title bar is the first wide blue band, preceding the blue menu sky.
            _,end=bands[0];top=end;bottom=min(height,end+int(width*.18));left=int(width*.58);right=int(width*.99);window_anchor=True
    region=normalized.crop((left,top,right,bottom))
    pixels=np.asarray(region,dtype=np.int16)
    red,green,blue=pixels[:,:,0],pixels[:,:,1],pixels[:,:,2]
    if np.count_nonzero((red>160)&(green>145)&(blue<120))<8 or np.count_nonzero((blue>100)&(blue>red+40)&(blue>green+20))<20:
        return {'loading':False,'mainClear':False}
    sizes=(18,20,22,24,26,28,30,32,36,40,44,48,52,56,60,64) if include_ending else (18,20,22,24,26,28,30,32,36,40,44)
    found={name:sorted([hit for template in templates+(PORTRAIT_TEMPLATES.get(name,[]) if include_ending else []) for hit in candidates(region,template,sizes)],key=lambda item:item['error'])
           for name,templates in TEMPLATES.items() if include_ending or name!='true-ending'}
    qualified={name:[hit for hit in rows if hit['error']<=.115 and hit['correlation']>=.83] for name,rows in found.items()}
    # Full-image matching remains the first choice. Partial matching is bounded
    # to the known badge strip and is not used for three-badge ending updates.
    if not include_ending:
        # Preserve pixel-font spokes at video scale for the occlusion fallback.
        with Image.open(path) as source:
            partial_region=source.convert('RGB').resize((width,height),Image.Resampling.BICUBIC).crop((left,top,right,bottom))
        if not qualified['loading']:
            qualified['loading']=partial_candidates(partial_region,'loading',sizes)
        if qualified['loading'] and not qualified['main-clear']:
            qualified['main-clear']=partial_candidates(partial_region,'main-clear',sizes)
    loading=qualified['loading']
    pairs=[(clock,hero) for clock in loading for hero in qualified['main-clear']
           if .018*width<=hero['x']-clock['x']<=.075*width and abs(hero['y']-clock['y'])<=8 and abs(hero['size']-clock['size'])<=6]
    result={'loading':bool(loading),'mainClear':bool(pairs),'previewBox':(left/width,top/height,right/width,bottom/height)}
    if include_ending:
        triples=[(clock,hero,ending) for clock,hero in pairs for ending in qualified['true-ending'] if .018*width<=ending['x']-hero['x']<=.075*width and abs(ending['y']-hero['y'])<=8 and abs(ending['size']-hero['size'])<=8]
        result['trueEnding']=bool(triples);result['windowAnchor']=window_anchor
        if triples:result['endingConfidence']=round((1-max(hit['error'] for hit in triples[0]))*100,1)
    if loading and loading[0].get('partial'):result['loadingPartial']={key:loading[0][key] for key in ('partial','comparedFraction')}
    if pairs and pairs[0][1].get('partial'):result['mainPartial']={key:pairs[0][1][key] for key in ('partial','comparedFraction')}
    if loading: result['loadingConfidence']=round((1-loading[0]['error'])*100,1)
    if pairs: result['mainConfidence']=round((1-pairs[0][1]['error'])*100,1)
    if debug: result['best']={name:rows[:2] for name,rows in found.items()}
    return result
