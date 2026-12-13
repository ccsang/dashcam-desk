export interface NormalizedBox {x:number;y:number;width:number;height:number}
/** Vision uses a bottom-left origin; evidence geometry uses top-left normalized source coordinates. */
export function sourceBox(box:NormalizedBox,crop:NormalizedBox={x:0,y:0,width:1,height:1}):NormalizedBox|null {
 if(![...Object.values(box),...Object.values(crop)].every(Number.isFinite)||box.width<=0||box.height<=0||box.x<0||box.y<0||box.x+box.width>1.000001||box.y+box.height>1.000001)return null;
 return {x:crop.x+box.x*crop.width,y:crop.y+(1-box.y-box.height)*crop.height,width:box.width*crop.width,height:box.height*crop.height};
}
export function plateCrop(width:number,height:number,tile:number) {
 const w=Math.floor(width/4)*2,h=Math.floor(height*0.65/2)*2;
 const x=Math.floor(width*tile/4/2)*2,y=Math.floor(height*0.23/2)*2;
 if(w<2||h<2||x+w>width||y+h>height)throw new Error('车牌裁切尺寸无效。');
 return {filter:`crop=${w}:${h}:${x}:${y}`,normalized:{x:x/width,y:y/height,width:w/width,height:h/height}};
}
