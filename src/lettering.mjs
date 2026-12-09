// Speech bubbles are drawn by the image model, words and all; the words are set again here.
// The detector finds each bubble, whatever is written inside is wiped, and the line is
// typeset to the bubble's own shape.
import { safeImagePath } from '../plugin/core.mjs';
// The picture to show: the lettered copy when there is one, else the picture as drawn.
export const shownUrl=job=>safeImagePath(job?.lettered)?job.lettered:job?.url;
const BASE=new URL('./vendor/bubbles/',import.meta.url);
const SIDE=640,MIN_SCORE=.45,MARK_SCORE=.05;
let loading=null;
async function detector(){
    loading??=(async()=>{
        const ort=await import(new URL('ort.wasm.min.mjs',BASE).href);
        ort.env.wasm.wasmPaths=BASE.href;ort.env.wasm.numThreads=1;ort.env.wasm.proxy=true;
        const session=await ort.InferenceSession.create(new URL('detector.onnx',BASE).href,{executionProviders:['wasm'],graphOptimizationLevel:'all'});
        return{ort,session};
    })();
    loading.catch(()=>{loading=null;});
    return loading;
}
const overlap=(a,b)=>{const w=Math.min(a.x1,b.x1)-Math.max(a.x0,b.x0),h=Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0);if(w<=0||h<=0)return 0;const i=w*h;return i/((a.x1-a.x0)*(a.y1-a.y0)+(b.x1-b.x0)*(b.y1-b.y0)-i);};
// Bubbles in reading order, and `marks`: lettering outside any bubble, such as a sound effect.
// A mark is only a guess, so nothing is done to one unless the user asks.
export async function findLettering(source){
    const {ort,session}=await detector(),W=source.width,H=source.height;
    const small=document.createElement('canvas');small.width=small.height=SIDE;
    const sctx=small.getContext('2d',{willReadFrequently:true});sctx.imageSmoothingQuality='high';sctx.drawImage(source,0,0,SIDE,SIDE);
    const {data}=sctx.getImageData(0,0,SIDE,SIDE),plane=SIDE*SIDE,input=new Float32Array(plane*3);
    for(let i=0;i<plane;i++){input[i]=data[i*4]/255;input[plane+i]=data[i*4+1]/255;input[plane*2+i]=data[i*4+2]/255;}
    const out=await session.run({images:new ort.Tensor('float32',input,[1,3,SIDE,SIDE]),orig_target_sizes:new ort.Tensor('int64',BigInt64Array.from([BigInt(SIDE),BigInt(SIDE)]),[1,2])});
    const labels=out.labels.data,boxes=out.boxes.data,scores=out.scores.data,found=[];
    for(let i=0;i<scores.length;i++){
        if(scores[i]<(Number(labels[i])===2?MARK_SCORE:MIN_SCORE))continue;
        const clamp=(v,max)=>Math.min(max,Math.max(0,Math.round(v)));
        found.push({kind:Number(labels[i]),score:scores[i],x0:clamp(boxes[i*4]/SIDE*W,W),y0:clamp(boxes[i*4+1]/SIDE*H,H),x1:clamp(boxes[i*4+2]/SIDE*W,W),y1:clamp(boxes[i*4+3]/SIDE*H,H)});
    }
    const bubbles=[];
    for(const box of found.filter(f=>f.kind===0).sort((a,b)=>b.score-a.score)){
        if(box.x1-box.x0<12||box.y1-box.y0<12||bubbles.some(kept=>overlap(kept,box)>.5))continue;
        bubbles.push(box);
    }
    for(const text of found.filter(f=>f.kind===1)){
        const cx=(text.x0+text.x1)/2,cy=(text.y0+text.y1)/2,home=bubbles.find(b=>cx>b.x0&&cx<b.x1&&cy>b.y0&&cy<b.y1);
        if(home)home.written=true;
    }
    const marks=[],inside=(a,b)=>{const w=Math.min(a.x1,b.x1)-Math.max(a.x0,b.x0),h=Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0);return w>0&&h>0?w*h/((a.x1-a.x0)*(a.y1-a.y0)):0;};
    for(const box of found.filter(f=>f.kind===2).sort((a,b)=>b.score-a.score)){
        const w=box.x1-box.x0,h=box.y1-box.y0;
        if(w<10||h<10||w>W*.6||h>H*.3||marks.length>=8)continue;
        if(bubbles.some(b=>inside(box,b)>.3)||marks.some(kept=>inside(box,kept)>.5||inside(kept,box)>.5))continue;
        marks.push(box);
    }
    // Top to bottom; bubbles on about the same level go left to right.
    const order=(a,b)=>{const ay=(a.y0+a.y1)/2,by=(b.y0+b.y1)/2;return Math.abs(ay-by)<Math.min(a.y1-a.y0,b.y1-b.y0)*.4?a.x0-b.x0:ay-by;},plain=({x0,y0,x1,y1})=>({x0,y0,x1,y1});
    return{bubbles:bubbles.sort(order).map(plain),marks:marks.sort(order).map(plain)};
}
export const findBubbles=async source=>(await findLettering(source)).bubbles;

// The inside of one bubble: which pixels are its paper, and the paper's colour.
function bubbleInside(pixels,W,H,box){
    const x0=Math.max(0,box.x0-2),y0=Math.max(0,box.y0-2),x1=Math.min(W,box.x1+2),y1=Math.min(H,box.y1+2),w=x1-x0,h=y1-y0;
    const at=(x,y)=>((y0+y)*W+x0+x)*4;
    // The commonest colour in the middle of the bubble is its paper.
    const bins=new Map(),mx0=Math.floor(w*.2),mx1=Math.ceil(w*.8),my0=Math.floor(h*.2),my1=Math.ceil(h*.8);
    for(let y=my0;y<my1;y++)for(let x=mx0;x<mx1;x++){const i=at(x,y),key=(pixels[i]>>4)<<8|(pixels[i+1]>>4)<<4|pixels[i+2]>>4;const bin=bins.get(key)??[0,0,0,0];bin[0]++;bin[1]+=pixels[i];bin[2]+=pixels[i+1];bin[3]+=pixels[i+2];bins.set(key,bin);}
    const top=[...bins.values()].sort((a,b)=>b[0]-a[0])[0];if(!top)return null;
    const paper=[top[1]/top[0],top[2]/top[0],top[3]/top[0]];
    const near=(x,y,limit)=>{const i=at(x,y),r=pixels[i]-paper[0],g=pixels[i+1]-paper[1],b=pixels[i+2]-paper[2];return r*r+g*g+b*b<limit;};
    // 1 = paper reached from the middle, 2 = something enclosed by paper (writing), 0 = outside.
    const mask=new Uint8Array(w*h),stack=[];
    for(let y=my0;y<my1;y++)for(let x=mx0;x<mx1;x++)if(near(x,y,900)){mask[y*w+x]=1;stack.push(y*w+x);}
    while(stack.length){
        const p=stack.pop(),px=p%w,py=(p-px)/w;
        for(const [nx,ny] of [[px+1,py],[px-1,py],[px,py+1],[px,py-1]]){
            if(nx<0||ny<0||nx>=w||ny>=h||mask[ny*w+nx]||!near(nx,ny,3600))continue;
            mask[ny*w+nx]=1;stack.push(ny*w+nx);
        }
    }
    const outside=new Uint8Array(w*h);
    const seed=(x,y)=>{const p=y*w+x;if(!mask[p]&&!outside[p]){outside[p]=1;stack.push(p);}};
    for(let x=0;x<w;x++){seed(x,0);seed(x,h-1);}for(let y=0;y<h;y++){seed(0,y);seed(w-1,y);}
    while(stack.length){
        const p=stack.pop(),px=p%w,py=(p-px)/w;
        for(const [nx,ny] of [[px+1,py],[px-1,py],[px,py+1],[px,py-1]])if(nx>=0&&ny>=0&&nx<w&&ny<h)seed(nx,ny);
    }
    let area=0;for(let p=0;p<mask.length;p++){if(!mask[p]&&!outside[p])mask[p]=2;if(mask[p])area++;}
    if(area<w*h*.15)return null;
    return{x0,y0,w,h,mask,paper,area};
}
// Wipes what is written inside. A bubble of one flat colour is repainted whole, up to a thin
// rim beside its outline, so no smudge of the old letters is left; a shaded bubble has only
// the marks and their soft edges covered, with the colours beside them carried across.
function wipe(pixels,W,inside){
    const {x0,y0,w,h,mask,paper}=inside,index=p=>((y0+(p-p%w)/w)*W+x0+p%w)*4;
    let count=0,sum=[0,0,0],square=0;
    for(let p=0;p<mask.length;p++){
        if(mask[p]!==1)continue;
        const i=index(p),r=pixels[i]-paper[0],g=pixels[i+1]-paper[1],b=pixels[i+2]-paper[2];
        if(r*r+g*g+b*b>400)continue;
        count++;sum[0]+=pixels[i];sum[1]+=pixels[i+1];sum[2]+=pixels[i+2];square+=r*r+g*g+b*b;
    }
    const flat=count>inside.area*.55&&Math.sqrt(square/Math.max(1,count))<9,fill=count?sum.map(v=>Math.round(v/count)):paper;
    // How far each inside pixel is from the outline, up to `rim`.
    const rim=3,depth=new Uint8Array(w*h);let ring=[];
    for(let p=0;p<mask.length;p++){
        if(!mask[p])continue;
        const px=p%w,py=(p-px)/w;
        if(px===0||py===0||px===w-1||py===h-1||!mask[p-1]||!mask[p+1]||!mask[p-w]||!mask[p+w]){depth[p]=1;ring.push(p);}
    }
    for(let d=2;d<=rim;d++){
        const next=[];
        for(const p of ring){const px=p%w;for(const n of [px>0?p-1:-1,px<w-1?p+1:-1,p-w,p+w])if(n>=0&&n<mask.length&&mask[n]&&!depth[n]){depth[n]=d;next.push(n);}}
        ring=next;
    }
    const grow=flat?3:2,cover=new Uint8Array(w*h);
    for(let p=0;p<mask.length;p++){
        if(flat&&mask[p]&&!depth[p])cover[p]=1;
        if(mask[p]!==2)continue;
        const px=p%w,py=(p-px)/w;
        for(let dy=-grow;dy<=grow;dy++)for(let dx=-grow;dx<=grow;dx++){const nx=px+dx,ny=py+dy;if(nx>=0&&ny>=0&&nx<w&&ny<h&&mask[ny*w+nx])cover[ny*w+nx]=1;}
    }
    if(flat){
        // The rim keeps the outline's own soft edge; only what is clearly lettering there is covered.
        for(let p=0;p<mask.length;p++)if(cover[p]){const i=index(p);pixels[i]=fill[0];pixels[i+1]=fill[1];pixels[i+2]=fill[2];}
        return;
    }
    for(let y=0;y<h;y++){
        let x=0;
        while(x<w){
            if(!cover[y*w+x]){x++;continue;}
            let end=x;while(end<w&&cover[y*w+end])end++;
            // Two pixels clear of the run, where the paper is clean again.
            const pick=at=>at>=0&&at<w&&mask[y*w+at]===1?((y0+y)*W+x0+at)*4:-1,a=pick(x-3)>=0?pick(x-3):pick(x-1),b=pick(end+2)>=0?pick(end+2):pick(end);
            for(let k=x;k<end;k++){
                const i=((y0+y)*W+x0+k)*4,s=end-x>1?(k-x)/(end-x-1):0;
                for(let c=0;c<3;c++){const left=a>=0?pixels[a+c]:b>=0?pixels[b+c]:paper[c],right=b>=0?pixels[b+c]:left;pixels[i+c]=Math.round(left+(right-left)*s);}
            }
            x=end;
        }
    }
}
// For every row, the stretch of bubble around its middle column.
function rows(inside){
    const {w,h,mask}=inside,xs=[],ys=[];
    for(let y=0;y<h;y+=2)for(let x=0;x<w;x+=2)if(mask[y*w+x]){xs.push(x);ys.push(y);}
    xs.sort((a,b)=>a-b);ys.sort((a,b)=>a-b);
    const cx=xs[xs.length>>1],cy=ys[ys.length>>1],left=new Int32Array(h).fill(-1),right=new Int32Array(h).fill(-1);
    for(let y=0;y<h;y++){
        if(!mask[y*w+cx])continue;
        let l=cx,r=cx;while(l>0&&mask[y*w+l-1])l--;while(r<w-1&&mask[y*w+r+1])r++;
        left[y]=l;right[y]=r;
    }
    return{cx,cy,left,right};
}
const words=text=>text.trim().split(/\s+/).filter(Boolean);
// Lines of at most `limit(k)` wide, or null when the text needs more than `count` lines.
function wrap(tokens,measure,limit,count,cap=Infinity){
    const lines=[];let line='';
    for(const token of tokens){
        const max=Math.min(cap,limit(lines.length)),next=line?`${line} ${token}`:token;
        if(measure(next)<=max){line=next;continue;}
        if(!line||lines.length+1>=count)return null;
        lines.push(line);line=token;
        if(measure(line)>Math.min(cap,limit(lines.length)))return null;
    }
    if(line)lines.push(line);
    return lines.length<=count?lines:null;
}
// The largest type at which the line sits inside the bubble, as evenly filled lines.
function fit(ctx,inside,text,font,largest,smallest){
    const {cx,cy,left,right}=rows(inside),{h}=inside;
    const attempt=(size,tokens)=>{
        ctx.font=`${font.weight} ${size}px ${font.family}`;
        const measure=value=>ctx.measureText(value).width,lineHeight=size*1.24,pad=Math.max(3,size*.45);
        for(let count=1;count<=8;count++){
            const top=cy-count*lineHeight/2;if(top<0||top+count*lineHeight>h)break;
            const room=k=>{
                let half=Infinity;
                for(let y=Math.floor(top+k*lineHeight);y<Math.ceil(top+(k+1)*lineHeight);y++){if(left[y]<0)return 0;half=Math.min(half,cx-left[y],right[y]-cx);}
                return Math.max(0,half*2-pad*2);
            };
            let lines=wrap(tokens,measure,room,count);if(!lines)continue;
            // Narrow the lines while the count holds, so the last one is not left with a single word.
            let low=Math.max(...tokens.map(measure)),high=Math.max(...lines.map(measure));
            for(let i=0;i<7&&high-low>2;i++){const mid=(low+high)/2,tried=wrap(tokens,measure,room,count,mid);if(tried){lines=tried;high=mid;}else low=mid;}
            return{size,lineHeight,lines,top};
        }
        return null;
    };
    const tokens=words(text);
    for(let size=largest;size>=smallest;size-=Math.max(1,size*.06)){const done=attempt(Math.round(size),tokens);if(done)return{...done,cx};}
    // A word too long for the bubble is broken wherever it has to be.
    return{...(attempt(smallest,[...text.replace(/\s+/g,' ').trim()].map(ch=>ch))??{size:smallest,lineHeight:smallest*1.24,lines:[text],top:cy-smallest*.62}),cx,loose:true};
}
// A plain oval bubble around the line, centred on the bubble it replaces and kept on the page.
function ownBubble(ctx,box,inside,text,font,size,W,H){
    ctx.font=`${font.weight} ${size}px ${font.family}`;
    const measure=value=>ctx.measureText(value).width,tokens=words(text),lineHeight=size*1.24,widest=Math.max(...tokens.map(measure)),whole=measure(tokens.join(' '));
    // The wrap whose block is nearest a comfortable oval, a little under twice as wide as high.
    let best=null;
    for(let limit=widest;limit<=whole+1;limit+=Math.max(4,size*.5)){
        const lines=wrap(tokens,measure,()=>limit,12);if(!lines)continue;
        const w=Math.max(...lines.map(measure)),h=lines.length*lineHeight,off=Math.abs(Math.log(w/h/1.8))+(w>W*.7?2:0);
        if(!best||off<best.off)best={lines,w,h,off};
    }
    best??={lines:[text],w:whole,h:lineHeight};
    const rx=Math.min(W/2-4,Math.max(best.w/2*1.42+size*.3,(box.x1-box.x0)/2+3)),ry=Math.min(H/2-4,Math.max(best.h/2*1.42+size*.3,(box.y1-box.y0)/2+3));
    const cx=Math.min(W-rx-4,Math.max(rx+4,(box.x0+box.x1)/2)),cy=Math.min(H-ry-4,Math.max(ry+4,(box.y0+box.y1)/2));
    const paper=inside?.paper??[255,255,255],dark=paper[0]*.299+paper[1]*.587+paper[2]*.114<110;
    ctx.save();ctx.beginPath();ctx.ellipse(cx,cy,rx,ry,0,0,Math.PI*2);
    ctx.fillStyle=`rgb(${paper.map(Math.round).join(',')})`;ctx.fill();ctx.lineWidth=Math.max(2,W*.0035);ctx.strokeStyle=dark?'#f4f4f4':'#141414';ctx.stroke();
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=dark?'#f4f4f4':'#141414';
    for(const [k,line] of best.lines.entries())ctx.fillText(line,cx,cy-best.h/2+(k+.5)*lineHeight);
    ctx.restore();
    return{size,lines:best.lines.length,loose:false,redrawn:true};
}
export const DEFAULT_FONT={family:'"Nanum Gothic","Noto Sans KR","Apple SD Gothic Neo","Malgun Gothic",sans-serif',weight:700};
// Writes `lines[i]` into `bubbles[i]` on the canvas. Bubbles with no line are wiped and left empty.
// Takes lettering off the artwork itself. What stands out from its surroundings inside the box is
// the lettering; it is filled from the colours around it, which suits soft backgrounds and leaves
// a smear on detailed ones. Returns how light the place is, for the colour of what is written next.
function clearMark(pixels,W,H,box){
    const pad=8,x0=Math.max(0,box.x0-pad),y0=Math.max(0,box.y0-pad),x1=Math.min(W,box.x1+pad),y1=Math.min(H,box.y1+pad),w=x1-x0,h=y1-y0;
    if(w<4||h<4)return{light:255,was:box};
    const at=(x,y)=>((y0+y)*W+x0+x)*4,lum=i=>pixels[i]*.299+pixels[i+1]*.587+pixels[i+2]*.114;
    // The surroundings: the median colour around each point of a coarse grid.
    const step=6,reach=12,gw=Math.ceil(w/step)+1,gh=Math.ceil(h/step)+1,grid=new Float32Array(gw*gh*3);
    for(let gy=0;gy<gh;gy++)for(let gx=0;gx<gw;gx++){
        const cx=Math.min(w-1,gx*step),cy=Math.min(h-1,gy*step),near=[];
        for(let y=Math.max(0,cy-reach);y<=Math.min(h-1,cy+reach);y+=3)for(let x=Math.max(0,cx-reach);x<=Math.min(w-1,cx+reach);x+=3)near.push(at(x,y));
        near.sort((a,b)=>lum(a)-lum(b));const mid=near[near.length>>1],g=(gy*gw+gx)*3;
        grid[g]=pixels[mid];grid[g+1]=pixels[mid+1];grid[g+2]=pixels[mid+2];
    }
    const around=(x,y,c)=>{const fx=x/step,fy=y/step,ix=Math.min(gw-2,Math.floor(fx)),iy=Math.min(gh-2,Math.floor(fy)),tx=fx-ix,ty=fy-iy,g=(a,b)=>grid[((iy+b)*gw+ix+a)*3+c];return(g(0,0)*(1-tx)+g(1,0)*tx)*(1-ty)+(g(0,1)*(1-tx)+g(1,1)*tx)*ty;};
    const mask=new Uint8Array(w*h),bx0=box.x0-x0-3,by0=box.y0-y0-3,bx1=box.x1-x0+3,by1=box.y1-y0+3;let light=0,count=0;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=at(x,y),r=around(x,y,0),g=around(x,y,1),b=around(x,y,2);light+=r*.299+g*.587+b*.114;count++;
        if(x<bx0||y<by0||x>=bx1||y>=by1)continue;
        const d=Math.abs(pixels[i]-r)+Math.abs(pixels[i+1]-g)+Math.abs(pixels[i+2]-b);
        if(d>70)mask[y*w+x]=1;
    }
    // Hand lettering is ink with a white edge, or white with an ink edge. Where the box holds
    // that, only ink beside white and white beside ink is taken, and the drawing under and
    // around the letters is left as it is.
    const ink=new Uint8Array(w*h),white=new Uint8Array(w*h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=at(x,y),l=lum(i),spread=Math.max(pixels[i],pixels[i+1],pixels[i+2])-Math.min(pixels[i],pixels[i+1],pixels[i+2]);if(l<75)ink[y*w+x]=1;else if(l>205&&spread<45)white[y*w+x]=1;}
    const beside=(from,reach)=>{const out=new Uint8Array(w*h);for(let y=0;y<h;y++)for(let x=0;x<w;x++){if(!from[y*w+x])continue;for(let dy=-reach;dy<=reach;dy++)for(let dx=-reach;dx<=reach;dx++){const nx=x+dx,ny=y+dy;if(nx>=0&&ny>=0&&nx<w&&ny<h)out[ny*w+nx]=1;}}return out;};
    // White that runs out of the box is the drawing: a gutter, a bright wall. Ink is taken only
    // beside the white that is left, so a panel edge or a line of hair away from the letters stays.
    const leave=kind=>{
        const stack=[],seed=(x,y)=>{const p=y*w+x;if(kind[p]===1){kind[p]=2;stack.push(p);}};
        for(let x=0;x<w;x++){seed(x,0);seed(x,h-1);}for(let y=0;y<h;y++){seed(0,y);seed(w-1,y);}
        while(stack.length){const p=stack.pop(),px=p%w,py=(p-px)/w;if(px>0)seed(px-1,py);if(px<w-1)seed(px+1,py);if(py>0)seed(px,py-1);if(py<h-1)seed(px,py+1);}
        for(let p=0;p<kind.length;p++)kind[p]=kind[p]===1?1:0;
    };
    leave(white);
    const byWhite=beside(white,6),byInk=beside(ink,6),pair=new Uint8Array(w*h);let paired=0;
    for(let p=0;p<mask.length;p++)if((ink[p]&&byWhite[p])||(white[p]&&byInk[p])){pair[p]=1;paired++;}
    if(paired>(box.x1-box.x0)*(box.y1-box.y0)*.04)mask.set(pair);
    const cover=new Uint8Array(w*h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){if(!mask[y*w+x])continue;for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){const nx=x+dx,ny=y+dy;if(nx>0&&ny>0&&nx<w-1&&ny<h-1)cover[ny*w+nx]=1;}}
    // Filled from the rim inwards, each pixel from the neighbours already known, so the colours
    // come from the drawing right beside the letter and not from an average of the whole place.
    const todo=cover.slice();let rim=[];
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++)if(todo[y*w+x])rim.push(y*w+x);
    for(let round=0;rim.length&&round<200;round++){
        const next=[],done=[];
        for(const p of rim){
            const px=p%w,py=(p-px)/w;let n=0,r=0,g=0,b=0;
            for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const q=(py+dy)*w+px+dx;if(todo[q])continue;const i=at(px+dx,py+dy),k=dx&&dy?1:2;n+=k;r+=pixels[i]*k;g+=pixels[i+1]*k;b+=pixels[i+2]*k;}
            if(n<3){next.push(p);continue;}
            const i=at(px,py);pixels[i]=r/n;pixels[i+1]=g/n;pixels[i+2]=b/n;done.push(p);
        }
        if(!done.length){for(const p of next){const i=at(p%w,(p-p%w)/w);for(let c=0;c<3;c++)pixels[i+c]=around(p%w,(p-p%w)/w,c);}break;}
        for(const p of done)todo[p]=0;rim=next;
    }
    for(let pass=0;pass<3;pass++)for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
        if(!cover[y*w+x])continue;
        const i=at(x,y),l=at(x-1,y),r=at(x+1,y),u=at(x,y-1),d=at(x,y+1);
        for(let c=0;c<3;c++)pixels[i+c]=(pixels[i+c]*2+pixels[l+c]+pixels[r+c]+pixels[u+c]+pixels[d+c])/6;
    }
    // Where the lettering itself was, so that what is written next is the size of what was there.
    let tx0=w,ty0=h,tx1=0,ty1=0;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(mask[y*w+x]){if(x<tx0)tx0=x;if(x>tx1)tx1=x;if(y<ty0)ty0=y;if(y>ty1)ty1=y;}
    const was=tx1-tx0>=6&&ty1-ty0>=6?{x0:x0+tx0,y0:y0+ty0,x1:x0+tx1+1,y1:y0+ty1+1}:box;
    return{light:count?light/count:255,was};
}
// Faces for sound effects: id, name shown, family, Google Fonts name, and how much larger a small face is set.
// Hand-drawn faces come first, since a sound effect is scrawled more often than it is typeset.
// A face that is not on Google Fonts gives the address of its font file instead of a name there.
export const EFFECT_FONTS=[
    ['dokdo','굵은 붓','"Dokdo"','Dokdo',1.2],
    ['dry','거친 붓','"East Sea Dokdo"','East+Sea+Dokdo',1.4],
    ['brush','붓글씨','"Nanum Brush Script"','Nanum+Brush+Script',1.4],
    ['rough','거친 마커','"Black And White Picture"','Black+And+White+Picture',1],
    ['marker','굵은 마커','"Kirang Haerang"','Kirang+Haerang',1],
    ['hand','가는 손글씨','"Gamja Flower"','Gamja+Flower',1.1],
    ['sehyun','어비 세현체 (손글씨)','"UhBee Se_hyun"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_five@.2.0/UhBeeSe_hyun.woff',.5],
    ['star','빛나는별 (손글씨)','"Cafe24 Shiningstar"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_twelve@1.1/Cafe24Shiningstar.woff',1.25],
    ['serif','붓명조','"Yeon Sung"','Yeon+Sung',1],
    ['myeongjo','굵은 명조','"Noto Serif KR"','Noto+Serif+KR:wght@900',1,900],
    ['monsori','몬소리 (굵고 둥글게)','"Tmon Monsori"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_two@1.0/TmonMonsori.woff',1],
    ['jalnan','잘난체 (굵고 힘있게)','"Jalnan"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_four@1.2/JalnanOTF00.woff',1],
    ['aggro','어그로체 (굵은 고딕)','"SB Aggro B"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2108@1.1/SBAggroB.woff',1],
    ['gmarket','지마켓 산스 (굵게)','"Gmarket Sans Bold"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2001@1.1/GmarketSansBold.woff',1],
    ['ssurround','카페24 써라운드','"Cafe24 Ssurround"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2105_2@1.0/Cafe24Ssurround.woff',1],
    ['hanna','한나체','"BM Hanna Pro"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_seven@1.0/BMHANNAPro.woff',1],
    ['gong','이사만루 고딕','"Gong Gothic Medium"','https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_20-10@1.0/GongGothicMedium.woff',1],
    ['gothic','굵은 고딕','"Noto Sans KR"','Noto+Sans+KR:wght@900',1,900],
    ['fat','통통하게','"Bagel Fat One"','Bagel+Fat+One',1],
    ['heavy','묵직하게','"Black Han Sans"','Black+Han+Sans',1],
    ['block','각지고 세게','"Gasoek One"','Gasoek+One',.95],
    ['custom','직접 입력','','',1],
];
// How large a word is written, against the lettering it replaces.
export const EFFECT_SIZES=[['','원래 크기',1],['small','작게',.75],['large','크게',1.35],['huge','아주 크게',1.8]];
// `named` is a face already on the device, for the 직접 입력 choice.
export function effectFont(id,named=''){
    if(id==='custom'&&String(named).trim())return{family:`${quoted(named)},${DEFAULT_FONT.family}`,weight:400,web:'',scale:1};
    const [,,family,web,scale,weight=400]=EFFECT_FONTS.find(([name])=>name===id&&name!=='custom')??EFFECT_FONTS[0];
    return{family:`${family},${DEFAULT_FONT.family}`,weight,web,scale};
}
// A sound effect in the box: letters each a little off line, off angle and off size, with a
// thin outline. The word is set as large as the box it replaces, each letter as wide as it is
// drawn, so that it covers what was wiped and a mark like ! does not stand apart.
// `plain` is for a word inside its own small bubble: no outline, and kept within the bubble.
function drawEffect(ctx,box,text,light,W,face,plain=false,grow=1){
    const letters=[...text],n=letters.length,bw=box.x1-box.x0,bh=box.y1-box.y0,upright=n>1&&bh>bw*1.15;
    const font=size=>`${face.weight} ${size}px ${face.family}`;
    ctx.save();ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';
    ctx.font=font(100);const wide=letters.map(letter=>Math.min(1.1,Math.max(.32,ctx.measureText(letter).width/100)));
    const along=upright?n*.92:wide.reduce((sum,w)=>sum+w,0)*.94,across=upright?Math.max(...wide):1;
    const size=Math.round(Math.max(plain?9:W*.026,Math.min(W*.15,plain?Infinity:Math.sqrt(bw*bh)*.6,(upright?bh:bw)*(plain?.8:1)/along,(upright?bw:bh)*(plain?.8:1)/across))*(plain?1:(face.scale??1)**.5)*grow);
    const dark=light<95,cx=(box.x0+box.x1)/2,cy=(box.y0+box.y1)/2,places=[];let at=-along*size/2;
    for(const [k,letter] of letters.entries()){
        const step=(upright?.92:wide[k]*.94)*size,own=Math.round(size*(1+((k*7)%3-1)*.07)),sway=(k%2?1:-1)*size*.07,mid=at+step/2;at+=step;
        places.push({letter,own,x:upright?cx+sway:cx+mid,y:upright?cy+mid:cy+sway,turn:-.09+(k%2?.13:-.05)});
    }
    // Every outline first, so that none is laid over the letter beside it.
    for(const fill of plain?[true]:[false,true])for(const {letter,own,x,y,turn} of places){
        ctx.font=font(own);ctx.save();ctx.translate(x,y);ctx.rotate(turn);
        if(fill){ctx.fillStyle=dark?'#ffffff':'#1c1717';ctx.fillText(letter,0,0);}
        else{ctx.strokeStyle=dark?'#1b1616':'#ffffff';ctx.lineWidth=Math.max(2.5,own*.1);ctx.strokeText(letter,0,0);}
        ctx.restore();
    }
    ctx.restore();
}
// `marks[i]` is left alone unless `effects[i]` asks for it: {erase:true} wipes it, {text} wipes it and writes that instead.
export function letter(canvas,bubbles,lines,font=DEFAULT_FONT,marks=[],effects=[]){
    const ctx=canvas.getContext('2d',{willReadFrequently:true}),W=canvas.width,H=canvas.height,image=ctx.getImageData(0,0,W,H);
    const insides=bubbles.map(box=>bubbleInside(image.data,W,H,box));
    for(const inside of insides)if(inside)wipe(image.data,W,inside);
    const wanted=marks.map((box,i)=>{const text=String(effects[i]?.text??'').replace(/\s+/g,'');if(!text&&!effects[i]?.erase)return null;
        // A sound effect drawn in a small bubble of its own keeps the bubble: only the writing in it goes.
        const own=bubbleInside(image.data,W,H,box),held=own&&own.area>own.w*own.h*.5&&own.mask.includes(2);
        if(held)wipe(image.data,W,own);
        const cleared=held?{light:own.paper[0]*.299+own.paper[1]*.587+own.paper[2]*.114,was:box}:clearMark(image.data,W,H,box);
        return{box:cleared.was,text,held,grow:EFFECT_SIZES.find(([id])=>id===effects[i]?.size)?.[2]??1,face:effectFont(effects[i]?.face,effects[i]?.named),light:cleared.light};
    }).filter(Boolean);
    ctx.putImageData(image,0,0);
    const scale=font.scale??1,largest=Math.round(W*.048*scale),smallest=Math.max(9,Math.round(W*.02*scale));
    const set=insides.map((inside,i)=>inside&&lines[i]?.trim()?fit(ctx,inside,lines[i],font,Math.min(largest,Math.round(inside.h*.45)),smallest):null);
    // One page, one type size: the commonest fit, and smaller only where a bubble is tight.
    const sizes=set.filter(s=>s&&!s.loose).map(s=>s.size).sort((a,b)=>a-b),page=sizes.length?sizes[sizes.length>>1]:Math.round(W*.03*scale);
    const done=[];
    ctx.textAlign='center';ctx.textBaseline='middle';
    for(const [i,inside] of insides.entries()){
        let placed=set[i];
        // A bubble drawn too small for its line gets a bubble of the size the line needs, over the old one.
        if(lines[i]?.trim()&&(!inside||placed?.loose)){done.push(ownBubble(ctx,bubbles[i],inside,lines[i],font,page,W,H));ctx.textAlign='center';ctx.textBaseline='middle';continue;}
        if(!inside||!placed){done.push(null);continue;}
        if(placed.size>page)placed=fit(ctx,inside,lines[i],font,page,smallest);
        const dark=inside.paper[0]*.299+inside.paper[1]*.587+inside.paper[2]*.114<110;
        ctx.font=`${font.weight} ${placed.size}px ${font.family}`;ctx.fillStyle=dark?'#f4f4f4':'#141414';
        for(const [k,line] of placed.lines.entries())ctx.fillText(line,inside.x0+placed.cx,inside.y0+placed.top+(k+.5)*placed.lineHeight);
        done.push({size:placed.size,lines:placed.lines.length,loose:!!placed.loose});
    }
    for(const mark of wanted)if(mark.text)drawEffect(ctx,mark.box,mark.text,mark.light,W,mark.face,mark.held,mark.grow);
    return done;
}

const centre=box=>[(box.x0+box.x1)/2,(box.y0+box.y1)/2];
// Which line goes into which bubble. Bubbles and lines both run in reading order, so the
// pairing never crosses; a bubble far from its line's panel is left empty instead.
// `cells` are the planned panel boxes as fractions of the page, when the page has them.
export function pairLines(bubbles,lines,cells,W,H){
    const texts=bubbles.map(()=>''),spare=[];
    if(!bubbles.length)return{texts,spare:lines.map(line=>line.text)};
    const cellOf=box=>{if(!cells)return 0;const [x,y]=centre(box);let best=0,far=Infinity;cells.forEach((c,i)=>{const dx=Math.max(c.x0*W-x,0,x-c.x1*W)/W,dy=Math.max(c.y0*H-y,0,y-c.y1*H)/H,d=Math.hypot(dx,dy);if(d<far){far=d;best=i;}});return best;};
    const order=bubbles.map((box,i)=>({i,box,cell:cellOf(box)})).sort((a,b)=>a.cell-b.cell||0);
    const gap=(entry,line)=>{
        const c=cells?.[line.panel];if(!c)return 0;
        const [x,y]=centre(entry.box);return Math.hypot(Math.max(c.x0*W-x,0,x-c.x1*W)/W,Math.max(c.y0*H-y,0,y-c.y1*H)/H);
    };
    const n=order.length,m=lines.length,SKIP_BUBBLE=.3,SKIP_LINE=.45,pairs=[];
    const cost=Array.from({length:n+1},()=>new Float64Array(m+1)),step=Array.from({length:n+1},()=>new Uint8Array(m+1));
    for(let i=0;i<=n;i++)for(let j=0;j<=m;j++){
        if(!i&&!j)continue;
        let best=Infinity,how=0;
        if(i&&j){const v=cost[i-1][j-1]+gap(order[i-1],lines[j-1]);if(v<best){best=v;how=1;}}
        if(i){const v=cost[i-1][j]+SKIP_BUBBLE;if(v<best){best=v;how=2;}}
        if(j){const v=cost[i][j-1]+SKIP_LINE;if(v<best){best=v;how=3;}}
        cost[i][j]=best;step[i][j]=how;
    }
    for(let i=n,j=m;i||j;){
        const how=step[i][j];
        if(how===1){pairs.push([order[i-1],lines[j-1]]);i--;j--;}else if(how===2)i--;else{spare.unshift(lines[j-1].text);j--;}
    }
    // Two people speaking in one panel: each line goes to the bubble nearer its speaker,
    // since the order they were written in says nothing about left and right.
    const reach=(entry,line)=>{const c=cells[line.panel],[x,y]=centre(entry.box);return Math.hypot((c.x0+line.x*(c.x1-c.x0))*W-x,(c.y0+line.y*(c.y1-c.y0))*H-y);};
    for(const panel of new Set(pairs.map(([,line])=>line.panel))){
        const group=pairs.filter(([,line])=>line.panel===panel);
        if(group.length!==2||!cells?.[panel])continue;
        const [[a,la],[b,lb]]=group;
        if(reach(a,lb)+reach(b,la)<reach(a,la)+reach(b,lb)){group[0][1]=lb;group[1][1]=la;}
    }
    for(const [entry,line] of pairs)texts[entry.i]=line.text;
    return{texts,spare};
}
export async function pictureCanvas(url){
    const response=await fetch(url);if(!response.ok)throw new Error('그림을 읽을 수 없습니다.');
    const image=await createImageBitmap(await response.blob());
    try{const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;canvas.getContext('2d',{willReadFrequently:true}).drawImage(image,0,0);return canvas;}
    finally{image.close();}
}
// Typefaces for bubbles: id, name shown, family, weight, the Google Fonts name it is fetched by,
// and how much larger a face with small letters is set.
export const BUBBLE_FONTS=[
    ['plex','깔끔한 고딕','"IBM Plex Sans KR"',600,'IBM+Plex+Sans+KR:wght@600',1],
    ['plexthin','가는 고딕','"IBM Plex Sans KR"',400,'IBM+Plex+Sans+KR:wght@400',1],
    ['plexlight','아주 가는 고딕','"IBM Plex Sans KR"',300,'IBM+Plex+Sans+KR:wght@300',1],
    ['gothic','굵은 고딕','"Gothic A1"',700,'Gothic+A1:wght@700',1],
    ['gowun','부드러운 고딕','"Gowun Dodum"',400,'Gowun+Dodum',1],
    ['jua','둥글고 굵게','"Jua"',400,'Jua',1],
    ['dohyeon','각지고 굵게','"Do Hyeon"',400,'Do+Hyeon',1],
    ['gaegu','손글씨','"Gaegu"',700,'Gaegu:wght@700',1.2],
    ['gamja','만화 손글씨','"Gamja Flower"',400,'Gamja+Flower',1.25],
    ['poor','동글한 손글씨','"Poor Story"',400,'Poor+Story',1.15],
    ['pen','펜글씨','"Nanum Pen Script"',400,'Nanum+Pen+Script',1.45],
    ['system','기기 기본 글꼴','',700,'',1],
    ['custom','직접 입력','',700,'',1],
];
const quoted=name=>`"${String(name).replace(/["\\;{}]/g,'').trim()}"`;
// The typeface for a setting: one of the list, or a family the user named.
export function bubbleFont(id,custom=''){
    const [key,,family,weight,web,scale]=BUBBLE_FONTS.find(([name])=>name===id)??BUBBLE_FONTS[0];
    if(key==='custom'&&custom.trim())return{family:`${quoted(custom)},${DEFAULT_FONT.family}`,weight:700,scale:1};
    return{family:family?`${family},${DEFAULT_FONT.family}`:DEFAULT_FONT.family,weight,web,scale};
}
const sheets=new Map();
// A web font has to be in before a canvas can draw with it; without it the device's own gothic is used.
export async function readyFont(font,sample){
    try{
        if(font.web?.startsWith('https://')&&!sheets.has(font.web)){
            const face=new FontFace(font.family.split(',')[0].replace(/"/g,''),`url(${font.web})`,{weight:String(font.weight)});
            sheets.set(font.web,Promise.race([face.load().then(loaded=>{document.fonts.add(loaded);},()=>{}),new Promise(resolve=>setTimeout(resolve,15000))]));
        }
        if(font.web&&!sheets.has(font.web)){
            const link=document.createElement('link');link.rel='stylesheet';link.href=`https://fonts.googleapis.com/css2?family=${font.web}&display=swap`;
            sheets.set(font.web,new Promise(resolve=>{link.onload=link.onerror=resolve;document.head.append(link);setTimeout(resolve,8000);}));
        }
        await sheets.get(font.web);
        await Promise.race([document.fonts.load(`${font.weight} 20px ${font.family}`,sample||'가'),new Promise(resolve=>setTimeout(resolve,10000))]);
    }catch{/* the next font in the list is used */}
}
