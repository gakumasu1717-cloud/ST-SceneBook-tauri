import { el, button, field, modal, segmented, slider } from './ui.mjs';

// Retouching a picture, after Marinara Engine's image editor. Paint over a part with the
// brush and only that part is drawn again (inpainting); paint nothing and the whole picture
// is redrawn from itself (image to image), Strength saying how far it may change.
// The mask is painted at the picture's own size and sent as NovelAI wants it: black and
// white, in blocks of 8 x 8 pixels.
const BLOCK=8;
// The painted area as a black and white PNG in 8 x 8 blocks, or '' when nothing is painted.
export function maskPng(canvas){
    const {width,height}=canvas,data=canvas.getContext('2d').getImageData(0,0,width,height).data;
    const out=document.createElement('canvas');out.width=width;out.height=height;
    const ctx=out.getContext('2d');ctx.fillStyle='#000';ctx.fillRect(0,0,width,height);ctx.fillStyle='#fff';
    let painted=false;
    for(let by=0;by<height;by+=BLOCK)for(let bx=0;bx<width;bx+=BLOCK){
        let hit=false;
        for(let y=by;y<Math.min(height,by+BLOCK)&&!hit;y++)for(let x=bx;x<Math.min(width,bx+BLOCK);x++)if(data[(y*width+x)*4+3]>40){hit=true;break;}
        if(hit){ctx.fillRect(bx,by,BLOCK,BLOCK);painted=true;}
    }
    return painted?out.toDataURL('image/png').split(',')[1]:'';
}
export function retouchEditor({imageUrl,width,height,prompt,seed,onSubmit}){
    const {dialog,body}=modal('그림 손보기','붓으로 칠한 곳만 다시 그립니다. 칠하지 않으면 그림 전체를 다듬습니다. 결과는 같은 자리에 새 버전으로 붙고 원본은 남습니다.');dialog.classList.add('ap2-retouch');
    // The picture with the mask over it, both at the picture's own pixel size.
    const stage=el('div','ap2-retouch-stage'),image=el('img'),mask=el('canvas','ap2-retouch-mask'),cursor=el('div','ap2-retouch-cursor');
    image.src=imageUrl;image.alt='손볼 그림';image.draggable=false;mask.width=width;mask.height=height;stage.style.aspectRatio=`${width} / ${height}`;
    // As big as the window allows while the whole picture stays in view.
    stage.style.width=`min(100%, calc(62vh * ${(width/height).toFixed(4)}))`;
    stage.append(image,mask,cursor);
    const paint=mask.getContext('2d');paint.lineCap=paint.lineJoin='round';paint.strokeStyle=paint.fillStyle='rgb(70,130,255)';
    let tool='brush',drawing=false,last=null,mode=null;const history=[];
    const tools=segmented('도구',[['brush','붓'],['eraser','지우개']],tool,value=>{tool=value;});
    const size=slider('붓 크기',Math.round(Math.max(width,height)/18),{min:8,max:Math.round(Math.max(width,height)/4),step:4});
    const remember=()=>{history.push(paint.getImageData(0,0,width,height));if(history.length>20)history.shift();};
    const undo=button('되돌리기',()=>{const previous=history.pop();if(previous){paint.putImageData(previous,0,0);update();}},false,'fa-rotate-left');
    const invert=button('뒤집기',()=>{remember();const data=paint.getImageData(0,0,width,height);for(let i=0;i<data.data.length;i+=4){const on=data.data[i+3]>40;data.data[i]=70;data.data[i+1]=130;data.data[i+2]=255;data.data[i+3]=on?0:255;}paint.putImageData(data,0,0);update();},false,'fa-circle-half-stroke');
    const clear=button('모두 지우기',()=>{remember();paint.clearRect(0,0,width,height);update();},false,'fa-eraser');
    const toolRow=el('div','ap2-retouch-tools');toolRow.append(tools.wrap,undo,invert,clear);
    // Where a pointer is on the picture, in the picture's pixels.
    const point=event=>{const r=mask.getBoundingClientRect();return{x:(event.clientX-r.left)*width/r.width,y:(event.clientY-r.top)*height/r.height};};
    const stroke=(from,to)=>{
        paint.globalCompositeOperation=tool==='eraser'?'destination-out':'source-over';paint.lineWidth=size.read();
        paint.beginPath();paint.moveTo(from.x,from.y);paint.lineTo(to.x,to.y);paint.stroke();
        paint.beginPath();paint.arc(to.x,to.y,size.read()/2,0,Math.PI*2);paint.fill();
    };
    const showCursor=event=>{const r=mask.getBoundingClientRect(),d=size.read()*r.width/width;Object.assign(cursor.style,{width:`${d}px`,height:`${d}px`,left:`${event.clientX-r.left}px`,top:`${event.clientY-r.top}px`});cursor.hidden=false;};
    mask.addEventListener('pointerdown',event=>{if(event.button>0)return;event.preventDefault();mask.setPointerCapture(event.pointerId);remember();drawing=true;last=point(event);stroke(last,last);showCursor(event);});
    mask.addEventListener('pointermove',event=>{showCursor(event);if(!drawing)return;const next=point(event);stroke(last,next);last=next;});
    const finish=()=>{if(!drawing)return;drawing=false;update();};
    mask.addEventListener('pointerup',finish);mask.addEventListener('pointercancel',finish);mask.addEventListener('pointerleave',()=>{cursor.hidden=true;});
    cursor.hidden=true;
    // What will be sent: the prompt as the picture was drawn, open to changes.
    const text=field('프롬프트',prompt??'',{multiline:true,rows:3,help:'칠한 곳에 그릴 것을 더하거나 바꾸세요. 그림 전체의 프롬프트를 그대로 두어도 됩니다.'});
    const strength=slider('바꾸는 정도 (Strength)',1,{min:0.01,max:1,step:0.01});
    const noise=slider('노이즈 (Noise)',0,{min:0,max:0.99,step:0.01,help:'그림 전체를 다듬을 때만 씁니다. 올리면 디테일이 늘어납니다.'});
    const keepSeed=field('원래 시드로',false,{type:'checkbox',help:Number.isInteger(seed)?`Seed ${seed}. 끄면 새 시드로 그립니다.`:'끄면 새 시드로 그립니다.'});
    const status=el('p','ap2-note');status.setAttribute('role','status');
    const isPainted=()=>{const data=paint.getImageData(0,0,width,height).data;for(let i=3;i<data.length;i+=16)if(data[i]>40)return true;return false;};
    // The mode follows the mask: something painted is inpainting, nothing painted is a whole-picture edit.
    // Switching sets NovelAI's usual strength for it: 1 for inpainting, 0.7 for a whole picture.
    function update(){
        const painted=isPainted();
        if(mode!==null&&painted===(mode==='infill'))return;
        mode=painted?'infill':'img2img';
        status.textContent=painted?'칠한 곳만 다시 그립니다 (인페인트). 칠한 곳 둘레까지 조금 넉넉히 칠하면 경계가 자연스럽습니다.':'칠한 곳이 없어 그림 전체를 다듬습니다 (그림 편집). 바꾸는 정도가 낮을수록 원래 그림에 가깝습니다.';
        strength.limit(0.01,painted?1:0.99);strength.input.value=painted?'1':'0.7';strength.input.dispatchEvent(new Event('input'));
        noise.wrap.hidden=painted;
    }
    body.append(stage,toolRow,size.wrap,status,text.wrap,strength.wrap,noise.wrap,keepSeed.wrap);update();
    // The picture as wide as the window allows while all of it stays in view (in pixels, so a phone never overflows).
    const fit=()=>{const room=Math.min(body.clientWidth||innerWidth,innerWidth)-4;stage.style.width=`${Math.max(120,Math.min(room,innerHeight*0.62*width/height))}px`;};
    fit();requestAnimationFrame(fit);addEventListener('resize',fit);dialog.addEventListener('close',()=>removeEventListener('resize',fit),{once:true});
    const footer=el('footer','ap2-footer ap2-editor-footer'),right=el('div','ap2-actions');
    right.append(button('손보기',async()=>{
        // NovelAI takes up to 1 for inpainting and below 1 for a whole-picture edit.
        const data=maskPng(mask),edit={mode:data?'infill':'img2img',strength:Math.min(data?1:0.99,strength.read()),...(data?{mask:data}:{noise:noise.read()})};
        await onSubmit({edit,prompt:text.read().trim(),keepSeed:keepSeed.read()});dialog.close();
    },true,'fa-paintbrush'));
    footer.append(el('div','ap2-actions'),right);dialog.append(footer);
    return dialog;
}
