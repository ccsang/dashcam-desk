import cv2,numpy as np,json,subprocess,tempfile,sys
from pathlib import Path
temporary=tempfile.TemporaryDirectory(prefix='target-track-test-');root=Path(temporary.name);fps=10;w,h=640,360
rng=np.random.default_rng(4);texture=rng.integers(30,230,(100,120,3),dtype=np.uint8)
v=cv2.VideoWriter(str(root/'synthetic.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),fps,(w,h))
for i in range(60):
 image=np.full((h,w,3),50,np.uint8);x=120+2*i
 if i<30:image[200:300,x:x+120]=texture
 if i>=35:image[200:300,400:520]=texture
 v.write(image)
v.release()
config={'startSeconds':0,'durationSeconds':6,'anchorSeconds':1.5,'bbox':{'x':190/640,'y':260/360,'width':20/640,'height':8/360}}
(root/'synthetic.json').write_text(json.dumps(config))
r=json.loads(subprocess.check_output([sys.executable,'scripts/track-target.py',str(root/'synthetic.mp4'),str(root/'synthetic.json')]))
assert sum(s['state']!='uncertain' for s in r['samples'])>=20
assert all(s['state']=='uncertain' for s in r['samples'] if s['seconds']>=3.1)
print('PASS moving textured target is tracked; disappearance stays lost despite identical distractor reappearance')
