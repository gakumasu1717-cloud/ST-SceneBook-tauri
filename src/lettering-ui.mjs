import { el, button, field, modal } from './ui.mjs';
import { EFFECT_FONTS, EFFECT_SIZES } from './lettering.mjs';
const peekAt=(canvas,box)=>{
    const peek=el('canvas','ap2-bubble-peek'),pad=8,x=Math.max(0,box.x0-pad),y=Math.max(0,box.y0-pad),w=Math.min(canvas.width,box.x1+pad)-x,h=Math.min(canvas.height,box.y1+pad)-y;
    peek.width=w;peek.height=h;peek.getContext('2d').drawImage(canvas,x,y,w,h,0,0,w,h);return peek;
};
// One row per bubble, top to bottom: a look at the bubble and the line that goes in it.
// Below them, lettering outside the bubbles, found or marked by hand: each is left as drawn
// unless a word is typed for it or it is set to be wiped. `spare` are lines that found no bubble.
export function bubbleEditor({canvas,boxes,texts,spare=[],marks=[],effects=[],onSave}){
    const {dialog,body}=modal('말풍선 · 효과음','말풍선마다 들어갈 대사를 고칩니다. 비워 두면 그 말풍선은 빈 채로 둡니다.');
    const list=el('div','ap2-bubble-list'),inputs=[];
    for(const [i,box] of boxes.entries()){
        const row=el('div','ap2-bubble-row'),input=field(`말풍선 ${i+1}`,texts[i]??'',{multiline:true,rows:2});inputs.push(input);
        row.append(peekAt(canvas,box),input.wrap);list.append(row);
    }
    if(boxes.length)body.append(list);
    if(spare.length){const left=el('div','ap2-bubble-spare');left.append(el('p','ap2-muted','말풍선을 찾지 못한 대사'),...spare.map(text=>el('p','',text)));body.append(left);}
    // Lettering outside the bubbles. The detector misses much hand lettering, so a place can
    // also be marked by hand: 자리 표시 is switched on and a box is dragged over the picture.
    const sounds=[],part=el('div','ap2-bubble-spare'),rows=el('div','ap2-bubble-list');
    part.append(el('p','ap2-muted','말풍선 밖 글자(효과음)입니다. 손대지 않으면 그림 그대로 둡니다. 글자를 적으면 그 자리를 지우고 손글씨로 다시 쓰고, 지우기만 켜면 지우기만 합니다. 글자가 아닌 것이 잡혔으면 그냥 두세요.'),rows);
    // One name for every effect set to 직접 입력: a face installed on this device.
    const named=field('직접 입력 글꼴 이름',effects.find(e=>e?.named)?.named??'',{placeholder:'기기에 설치된 글꼴 이름',help:'글씨에서 직접 입력을 고른 효과음에 씁니다. 이 기기에 설치된 글꼴만 쓸 수 있습니다.'});
    const showName=()=>{named.wrap.hidden=!sounds.some(s=>s.face.read()==='custom');};
    const addMark=(box,effect,own=false)=>{
        const row=el('div','ap2-bubble-row'),side=el('div','ap2-bubble-effect');
        const word=field(own?'표시한 자리':'효과음 후보',effect?.text??'',{placeholder:'예: 훌쩍'}),wipe=field('지우기만',!!effect?.erase&&!effect?.text,{type:'checkbox'});
        // A new word takes the face chosen last in this window.
        const face=field('글씨',effect?.face??sounds.at(-1)?.face.read()??EFFECT_FONTS[0][0],{choices:EFFECT_FONTS.map(([id,label])=>[id,label])}),size=field('크기',effect?.size??'',{choices:EFFECT_SIZES.map(([id,label])=>[id,label])}),entry={box,word,wipe,face,size};
        face.input.addEventListener('change',()=>{for(const other of sounds)if(!other.word.read().trim())other.face.input.value=face.read();showName();});
        word.input.maxLength=8;side.append(word.wrap,face.wrap,size.wrap,wipe.wrap);
        if(own)side.append(button('이 자리 빼기',()=>{sounds.splice(sounds.indexOf(entry),1);row.remove();showName();}));
        row.append(peekAt(canvas,box),side);rows.append(row);sounds.push(entry);showName();return entry;
    };
    for(const [i,box] of marks.entries())addMark(box,effects[i]);
    part.append(named.wrap);
    // The whole picture, to drag a box on. Dragging is on only while 자리 표시 is, so that a
    // tall picture can still be scrolled past by touch.
    const board=el('div','ap2-mark-board'),view=el('canvas','ap2-mark-view'),band=el('div','ap2-mark-band');band.hidden=true;
    view.width=canvas.width;view.height=canvas.height;view.getContext('2d').drawImage(canvas,0,0);board.append(view,band);
    let from=null;
    const arm=button('효과음 자리 직접 표시',()=>{const on=!board.classList.contains('is-armed');board.classList.toggle('is-armed',on);arm.classList.toggle('is-on',on);hint.hidden=!on;});
    const hint=el('p','ap2-muted','아래 그림에서 효과음 글자를 감싸도록 끌어서 네모를 그리세요. 글자보다 조금 넉넉하게 잡으면 깨끗이 지워집니다.');hint.hidden=true;
    const point=event=>{const r=view.getBoundingClientRect();return[Math.min(r.width,Math.max(0,event.clientX-r.left)),Math.min(r.height,Math.max(0,event.clientY-r.top)),r];};
    const draw=(a,b)=>{band.hidden=false;band.style.left=`${Math.min(a[0],b[0])}px`;band.style.top=`${Math.min(a[1],b[1])}px`;band.style.width=`${Math.abs(a[0]-b[0])}px`;band.style.height=`${Math.abs(a[1]-b[1])}px`;};
    view.addEventListener('pointerdown',event=>{if(!board.classList.contains('is-armed'))return;event.preventDefault();view.setPointerCapture(event.pointerId);from=point(event);draw(from,from);});
    view.addEventListener('pointermove',event=>{if(from)draw(from,point(event));});
    const finish=event=>{
        if(!from)return;const to=point(event),k=canvas.width/to[2].width,start=from;from=null;band.hidden=true;
        const box={x0:Math.round(Math.min(start[0],to[0])*k),y0:Math.round(Math.min(start[1],to[1])*k),x1:Math.round(Math.max(start[0],to[0])*k),y1:Math.round(Math.max(start[1],to[1])*k)};
        if(event.type==='pointercancel'||box.x1-box.x0<10||box.y1-box.y0<10)return;
        const entry=addMark(box,null,true);board.classList.remove('is-armed');arm.classList.remove('is-on');hint.hidden=true;
        entry.word.wrap.scrollIntoView({block:'center',behavior:'smooth'});entry.word.input.focus({preventScroll:true});
    };
    view.addEventListener('pointerup',finish);view.addEventListener('pointercancel',finish);
    part.append(arm,hint,board);body.append(part);
    const footer=el('footer','ap2-footer'),save=button('적용',async()=>{
        save.disabled=true;
        try{
            await onSave(inputs.map(input=>input.read().replace(/\s+/g,' ').trim()),sounds.map(({word,wipe,face,size})=>{const text=word.read().replace(/\s+/g,'').slice(0,8);return text?{text,face:face.read(),...(size.read()?{size:size.read()}:{}),...(face.read()==='custom'?{named:named.read().trim()}:{})}:wipe.read()?{erase:true}:{};}),sounds.map(s=>s.box));
            dialog.close();
        }finally{save.disabled=false;}
    },true);
    footer.append(button('취소',()=>dialog.close()),save);dialog.append(footer);
    return dialog;
}
