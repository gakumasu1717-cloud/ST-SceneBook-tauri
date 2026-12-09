import { MODELS } from '../plugin/core.mjs';
import { illustrationBlocks, compileCharacter } from './context.mjs';
import { sourceKey } from '../plugin/core.mjs';

// Photo exchange: a character sends a phone photo in the middle of a reply, as people
// do in a messenger: a selfie, a mirror selfie, or a shot of what they want to show.
// The reply carries it as a hidden comment where it is sent, so it stays out of sight
// while the reply streams and stays in the chat history: the next reply knows the
// photo was sent. SceneBook draws it into that place like a photo in a chat.
export const PHOTO_MODES=[['off','끄기'],['photo','사진만 (장면 삽화 대신)'],['both','장면 삽화와 함께']];
export const PHOTO_KINDS=[['selfie','셀카'],['mirror','거울 셀카'],['shot','찍은 사진']];
export const photoMode=config=>['photo','both'].includes(config?.photos)?config.photos:'off';

// What the chat model is told. {{char}} and {{user}} are filled in by SillyTavern.
export const PHOTO_PROMPT=`<photos>
{{char}} can send a photo from their phone, as people do in a messenger. A photo is a hidden line of its own, written exactly where it is sent in the reply:
<!--photo kind="selfie" shows="..." alt="..."-->
- kind: selfie (front camera at arm's length, {{char}} in frame), mirror ({{char}} photographing their reflection, phone visible) or shot (back camera on what {{char}} wants to show; {{char}} out of frame, at most a hand).
- shows: what is in the frame, in short English tags: expression, pose and clothes for a selfie or mirror; the thing itself for a shot; then place, time and light. A shot with nobody in it begins with no humans. No names.
- alt: the same in a few words, in the language of the chat.
- with (optional, selfie or mirror only): who else is in the photo, by name (for example "{{user}}"), only when they really are together right now.
- outfit (optional): English tags, only when {{char}} is dressed differently from usual.
A selfie is what an arm's-length front camera sees: faces and shoulders fill the frame and everyone in it looks into the lens. For a selfie or mirror write expressions, clothes and the background, not what people do to each other.
Send one only when a person really would: {{user}} asks for a picture or a selfie; {{char}} wants to show something, where they are, what they are eating or just bought; a mirror selfie before going out. Not to illustrate a mood. Most replies have none; at most one per reply unless {{user}} asks for more.
The line is not part of the message: the photo replaces it. Do not also narrate taking or sending it.
</photos>`;

const ATTR=/(\w+)\s*=\s*(?:"([^"]*)"|“([^”]*)”|'([^']*)')/g;
const kindOf=value=>{const k=String(value??'').toLowerCase().trim();return k.startsWith('mirror')?'mirror':k.startsWith('self')?'selfie':'shot';};
const clean=value=>String(value??'').replace(/["“”]/g,"'").replace(/\s+/g,' ').trim();
function attributes(text){
    const out={};for(const m of String(text).matchAll(ATTR))out[m[1].toLowerCase()]=clean(m[2]??m[3]??m[4]);
    return out;
}
// The hidden form, the one written back into the reply.
const commentOf=p=>`<!--photo kind="${p.kind}" shows="${p.shows}"${p.alt?` alt="${p.alt}"`:''}${p.with?` with="${p.with}"`:''}${p.outfit?` outfit="${p.outfit}"`:''}-->`;
// A visible "[photo: ...]" or "[selfie: ...]" line, which some models write instead, becomes the hidden form.
const VISIBLE=/^[ \t]*\[(photo|selfie)\s*:([^\]\n]*)\][ \t]*$/gim;
export function hidePhotoLines(source){
    const text=String(source??'');
    if(!/\[(?:photo|selfie)\s*:/i.test(text))return text;
    return text.replace(VISIBLE,(_,name,body)=>{const a=attributes(body),kind=name.toLowerCase()==='selfie'?'selfie':kindOf(a.kind);return commentOf(photoFields(a,kind));});
}
function photoFields(a,kind){
    const shows=(a.shows||a.context||a.prompt||a.alt||'').slice(0,600)||(kind==='shot'?'scenery':'smile');
    return{kind,shows,alt:(a.alt||a.caption||'').slice(0,200),with:kind==='shot'?'':(a.with||'').slice(0,120),outfit:(a.outfit||'').slice(0,200)};
}
const COMMENT=/<!--\s*photo\b([\s\S]*?)-->/gi;
// The photos in a reply, in order. Each has a stable id (its text and its place among
// the photos) and the paragraph it follows: index 0 means before the first paragraph.
export function readPhotos(source){
    const text=String(source??'');
    if(!/<!--\s*photo\b/i.test(text))return[];
    const blocks=illustrationBlocks(text.replace(COMMENT,m=>' '.repeat(m.length))),photos=[];
    for(const m of text.matchAll(COMMENT)){
        if(photos.length>=4)break;
        const a=attributes(m[1]),p=photoFields(a,kindOf(a.kind)),before=blocks.filter(b=>b.start<m.index),last=before.at(-1);
        photos.push({...p,id:`ph-${photos.length}-${sourceKey(m[0])}`,anchor:last?{index:last.index,quote:last.content}:{index:0,quote:''}});
    }
    return photos;
}
// Text a reader sees for a photo before it is drawn.
export const photoLabel=p=>p.alt||String(p.shows).split(',').map(x=>x.trim()).filter(x=>x&&!/^(no humans|solo|\d+(girls?|boys?|others?))$/i.test(x)).join(', ')||p.shows;

// The picture: it should look like a photo taken with that character's phone. The code
// decides the camera; the model only says what is in the frame. Tags are ones NovelAI knows.
const KIND=/^(girl|boy|other)\b/i;
export function photoScene(p,sender,config){
    const library=config.library??[],v5=MODELS[config.model]?.family===5;
    const find=name=>{const n=String(name??'').trim();if(!n)return null;
        if(/^(\{\{user\}\}|user|me|나|저)$/i.test(n))return library.find(x=>x.player)??null;
        return library.find(x=>x.name===n)??library.find(x=>x.name&&n.includes(x.name))??null;};
    const person=library.find(x=>x.name===sender)??null;
    const others=p.kind==='shot'?[]:String(p.with??'').split(/[,，、&]|\band\b|와 |과 |랑 /i).map(x=>x.trim()).filter(Boolean).map(find).filter((x,i,list)=>x&&x!==person&&list.indexOf(x)===i);
    const n=(sender?1:0)+others.length||1;
    // Everyone in the frame side by side, the photographer first, so nobody is drawn on top of another.
    const spot=i=>({x:n===1?.5:Math.round((.3+.4*i/(n-1))*100)/100,y:.45});
    const cast=(action,rest)=>[...(sender?[{name:sender,action,...(p.outfit?{outfit:p.outfit}:{}),...spot(0)}]:[]),...others.map((x,i)=>({name:x.name,action:rest,...spot(i+(sender?1:0))}))]
        .map(c=>compileCharacter(c,library,'visible')).filter(Boolean);
    // The subject count comes from each saved look (girl, boy, other), never from a guess.
    const counts=people=>{const tally={};for(const c of people){const k=String(c.prompt??'').match(KIND)?.[1]?.toLowerCase();if(k)tally[k]=(tally[k]||0)+1;}
        const list=Object.entries(tally).map(([k,v])=>`${v}${k}${v>1?'s':''}`);return list.length?`${list.join(', ')}${people.length===1?', solo':''}`:people.length===1?'solo':'';};
    const scene=(camera,prompt,characters=[],negative='')=>({title:'',camera,prompt:prompt.filter(Boolean).join(', '),negative,size:'portrait',characters,photo:{kind:p.kind}});
    // The photo frame comes before what is in it, a little weighted, so the scene does not turn it into an ordinary picture.
    const lead=tags=>`1.25::${tags}::`;
    if(p.kind==='selfie'){
        const people=cast('holding phone, outstretched arm, looking at viewer','looking at viewer');
        return scene('upper body',[counts(people),lead('selfie, holding phone, reaching towards viewer'),'foreshortening',p.shows,'cellphone photo',
            v5?`A casual phone selfie taken at arm's length${others.length?' with everyone squeezed into the frame and':' while'} looking straight into the front camera.`:''],people,'looking at another, looking away, from side, from behind');
    }
    if(p.kind==='mirror'){
        const people=cast('holding phone, smartphone, looking at phone','standing close, looking at mirror');
        return scene('straight-on, full body',[counts(people),lead('mirror selfie, reflection, holding phone'),'mirror, smartphone',p.shows,'cellphone photo',
            v5?'A mirror selfie where the phone is visible in the reflection.':''],people,'looking at another');
    }
    // Nobody in the photo: no people are drawn, whatever the art style asks for.
    const empty=/\bno humans\b/i.test(p.shows);
    return scene('',[p.shows,'cellphone photo',v5?'A casual phone photo of what the photographer wants to show while the photographer stays out of frame.':''],[],
        empty?'human, person, people, 1boy, 1girl, 2boys, 2girls, multiple boys, multiple girls, couple, face, hands':'');
}
