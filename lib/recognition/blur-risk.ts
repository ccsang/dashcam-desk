/** Directional edge attenuation heuristic, not a learned motion/deblur model. */
export function blurRisk(pixels:Uint8Array,width:number,height:number) {
 let gx=0,gy=0,dxx=0,dyy=0;
 for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++) {
  const i=y*width+x;
  gx+=(pixels[i+1]-pixels[i])**2;gy+=(pixels[i+width]-pixels[i])**2;
  dxx+=(pixels[i+1]+pixels[i-1]-2*pixels[i])**2;
  dyy+=(pixels[i+width]+pixels[i-width]-2*pixels[i])**2;
 }
 const count=(width-2)*(height-2);
 // Textureless images provide no reliable evidence about blur direction.
 const axes=[gx/count>4?Math.min(1,dxx/(2*gx)):null,gy/count>4?Math.min(1,dyy/(2*gy)):null];
 const available=axes.filter((value):value is number=>value!==null);
 return {blurRisk:available.length?1-Math.min(...available):null,blurMethod:'directional-edge-attenuation-v1' as const};
}
