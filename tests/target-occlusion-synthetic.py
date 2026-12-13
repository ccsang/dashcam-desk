"""Deterministic occlusion regressions; requires the local OpenCV runtime."""
import cv2,numpy as np,json,subprocess,tempfile,sys
from pathlib import Path
with tempfile.TemporaryDirectory(prefix='occlusion-test-') as temp:
 root=Path(temp);rng=np.random.default_rng(17);texture=rng.integers(30,230,(100,120,3),dtype=np.uint8)
 for mode in ['clear','brightness','gradual','crossing']:
  v=cv2.VideoWriter(str(root/f'{mode}.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),10,(640,360))
  for i in range(70):
   image=np.full((360,640,3),50,np.uint8);x=120+i
   image[200:300,x:x+120]=texture
   # Track patch lies x+40..100, y236..276. Occlude progressively, not one abrupt cut.
   if mode=='gradual' and i>=25:
    right=x+40+min(60,(i-25)*2);image[200:300,x+40:right]=90
   if mode=='crossing' and 25<=i<55:
    right=x+40+min(60,(i-25)*4);image[200:300,x+40:right]=180
   if mode=='brightness':image=np.clip(image.astype(np.int16)+min(35,i),0,255).astype(np.uint8)
   v.write(image)
  v.release()
  cfg={'startSeconds':0,'durationSeconds':7,'anchorSeconds':1.5,'bbox':{'x':195/640,'y':260/360,'width':20/640,'height':8/360}}
  (root/'input.json').write_text(json.dumps(cfg))
  r=json.loads(subprocess.check_output([sys.executable,'scripts/track-target.py',str(root/f'{mode}.mp4'),str(root/'input.json')]))
  samples=r['samples'];valid=[s for s in samples if s['state']!='uncertain'];print(mode,'last tracked',valid[-1]['seconds'])
  assert all(s['state']!='uncertain' for s in samples if 1.5<=s['seconds']<=2.4)
  if mode in ['clear','brightness']:assert all(s['state']!='uncertain' for s in samples if 1.5<=s['seconds']<=6.8)
  else:assert all(s['state']=='uncertain' for s in samples if s['seconds']>=4.8), 'must stop under substantial occlusion and never resume on its own'
  if mode=='crossing':
   def identity(t):
    return {'plate':'TEST123','videoId':'synthetic','fingerprint':'fixture','offsetSeconds':t,'bbox':{'x':(120+round(t*10)+60)/640,'y':260/360,'width':20/640,'height':8/360},'confidence':.99,'unambiguous':True}
   # OCR identities are injected test fixtures, not claims that random textures contain plates.
   args={'source':str(root/f'{mode}.mp4'),'target':identity(1.5),'anchors':[identity(5.6),identity(6.2)]}
   code="import {trackWithReacquisition} from './lib/recognition/target-reacquisition.ts';const a="+json.dumps(args)+";const r=await trackWithReacquisition(a.source,a.target,0,7,a.anchors);console.log(JSON.stringify(r));"
   recovered=json.loads(subprocess.check_output(['node','--experimental-strip-types','--input-type=module','-e',code]))
   assert len(recovered.get('reacquisitions',[]))==1
   assert all(s['state']=='uncertain' for s in recovered['samples'] if 3.1<=s['seconds']<=5.4)
   assert all(s.get('segment')==1 for s in recovered['samples'] if 5.7<=s['seconds']<=6.7)
print('PASS clear motion, occlusion, and optical-flow recovery with injected OCR identity fixtures')
