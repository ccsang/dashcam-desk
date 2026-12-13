"""Local anchored optical-flow track. Never reinitializes after loss; boxes are tracking regions, not vehicle detections."""
import json,sys,cv2,numpy as np
# Keep the original feature cohort instead of detecting new points each frame.
# Re-seeding can silently replace target features with road or adjacent-car features.
source, config_path = sys.argv[1:]
cfg=json.load(open(config_path)); cap=cv2.VideoCapture(source)
fps=cap.get(cv2.CAP_PROP_FPS)
if not fps or fps<=0: raise ValueError('invalid frame rate')
start=max(0,cfg['startSeconds']);end=start+min(30,cfg['durationSeconds']);anchor=cfg['anchorSeconds']
frames=[];cap.set(cv2.CAP_PROP_POS_MSEC,start*1000);last=-1
while True:
 ok,im=cap.read()
 if not ok:break
 t=cap.get(cv2.CAP_PROP_POS_MSEC)/1000
 if t>end:break
 if t-last<.095 and abs(t-anchor)>1/fps:continue
 last=t;h,w=im.shape[:2];width=min(1280,w);gray=cv2.cvtColor(cv2.resize(im,(width,round(h*width/w))),cv2.COLOR_BGR2GRAY)
 frames.append((t,gray))
cap.release()
if not frames:raise ValueError('no frames')
k=min(range(len(frames)),key=lambda i:abs(frames[i][0]-anchor))
if abs(frames[k][0]-anchor)>.15:raise ValueError('anchor unavailable')
h,w=frames[k][1].shape;b=cfg['bbox']
# Expand the known plate into a small rear-face patch; do not label it as a detected vehicle box.
x=max(0,(b['x']-b['width'])*w);y=max(0,(b['y']-3*b['height'])*h)
x2=min(w,(b['x']+2*b['width'])*w);y2=min(h,(b['y']+2*b['height'])*h)
box=np.array([x,y,x2,y2],dtype=float)
def crop(im,b):
 x,y,x2,y2=np.round(b).astype(int);return im[max(0,y):min(h,y2),max(0,x):min(w,x2)]
def features(im,b):
 mask=np.zeros_like(im);x,y,x2,y2=np.round(b).astype(int);mask[max(0,y):min(h,y2),max(0,x):min(w,x2)]=255
 return cv2.goodFeaturesToTrack(im,60,.015,3,mask=mask)
template=cv2.resize(crop(frames[k][1],box),(80,48))
records={k:{'seconds':frames[k][0],'state':'anchored','box':{'x':x/w,'y':y/h,'width':(x2-x)/w,'height':(y2-y)/h},'reason':'plate-anchored-patch'}}
for direction in [-1,1]:
 previous=frames[k][1];points=features(previous,box);region=box.copy();lost=False;recent=template.copy()
 origins=points.copy() if points is not None else None;initial_count=len(points) if points is not None else 0
 initial_area=cv2.contourArea(cv2.convexHull(origins)) if initial_count>=3 else 0
 for i in range(k+direction,len(frames) if direction==1 else -1,direction):
  t,im=frames[i];reason='lost';score=0.;inliers=0;retained=0.;coverage=0.
  if not lost and points is not None and len(points)>=6:
   q,st,_=cv2.calcOpticalFlowPyrLK(previous,im,points,None,winSize=(21,21),maxLevel=3)
   back,st2,_=cv2.calcOpticalFlowPyrLK(im,previous,q,None,winSize=(21,21),maxLevel=3)
   good=(st.ravel()==1)&(st2.ravel()==1)&(np.linalg.norm(points-back,axis=2).ravel()<1.2)
   # Flow can lock onto an occluder's edge despite a small forward/backward error.
   # Require local texture to survive too; flat occluder patches are not identity evidence.
   for j in np.flatnonzero(good):
    before=cv2.getRectSubPix(previous,(9,9),tuple(map(float,points[j,0])))
    after=cv2.getRectSubPix(im,(9,9),tuple(map(float,q[j,0])))
    corr=float(cv2.matchTemplate(before,after,cv2.TM_CCOEFF_NORMED)[0,0])
    if after.std()<3 or not np.isfinite(corr) or corr<.3:good[j]=False
   a=points[good];z=q[good]
   if len(a)>=6:
    matrix,mask=cv2.estimateAffinePartial2D(a,z,method=cv2.RANSAC,ransacReprojThreshold=2)
    if matrix is not None:
     inliers=int(mask.sum());scale=float(np.hypot(matrix[0,0],matrix[0,1]));corners=np.array([[[region[0],region[1]],[region[2],region[3]]]],dtype=np.float32)
     moved=cv2.transform(corners,matrix)[0];candidate=np.array([*moved[0],*moved[1]])
     surviving_origins=origins[good][mask.ravel()==1]
     retained=inliers/max(1,initial_count)
     coverage=cv2.contourArea(cv2.convexHull(surviving_origins))/initial_area if inliers>=3 and initial_area>0 else 0
     # Cumulative loss and spatial support are measured against the anchor, not last frame.
     if retained<.5 or coverage<.5:reason='occlusion-or-feature-support-lost'
     if retained>=.5 and coverage>=.5 and inliers>=6 and inliers/len(points)>=.7 and .8<scale<1.25 and candidate[0]>=0 and candidate[1]>=0 and candidate[2]<w and candidate[3]<h:
      patch=crop(im,candidate)
      if patch.size and min(patch.shape)>4:
       score=float(cv2.matchTemplate(cv2.resize(patch,(80,48)),template,cv2.TM_CCOEFF_NORMED)[0,0])
       adjacent=float(cv2.matchTemplate(cv2.resize(patch,(80,48)),recent,cv2.TM_CCOEFF_NORMED)[0,0])
       # Compare adjacent appearance: a fixed rear template changes under perspective.
       # At least 70% of surviving original features must agree on the same motion.
       if np.isfinite(score) and np.isfinite(adjacent) and adjacent>=.65:
        origins=surviving_origins;region=candidate;reason='flow-and-appearance';points=z[mask.ravel()==1].reshape(-1,1,2);recent=cv2.resize(patch,(80,48))
   if reason!='flow-and-appearance':lost=True
  else:lost=True
  records[i]={'seconds':t,'state':'uncertain' if lost else 'tracked','reason':reason if reason=='occlusion-or-feature-support-lost' else ('association-lost-no-reacquisition' if lost else reason),'retainedFeatureRatio':round(retained,3),'spatialCoverage':round(coverage,3),'similarity':round(score,3),'inliers':inliers}
  if not lost:records[i]['box']={'x':float(region[0]/w),'y':float(region[1]/h),'width':float((region[2]-region[0])/w),'height':float((region[3]-region[1])/h)}
  previous=im
print(json.dumps({'method':'anchored-optical-flow-v1','revision':2,'anchorSeconds':frames[k][0],'samples':[records[i] for i in sorted(records)]}))
