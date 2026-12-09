import { illustrationBlocks } from './context.mjs';

// A line of dialogue laid over the bottom of a picture, like a subtitle in a game CG.
// It is drawn on the screen only; the picture file and the prompt never change.
const QUOTE=/["“「『]([^"”」』\n]{2,90})["”」』]/g;
// Spoken lines of a text, in order, without hidden comments and without lines that are only punctuation.
export function dialogueLines(text){
    return [...String(text??'').replace(/<!--[\s\S]*?-->/g,'').matchAll(QUOTE)].map(m=>m[1].trim()).filter(line=>line&&!/^[\s.…!?~\-—]+$/.test(line));
}
// The line for one picture: one the user wrote or cleared, else the last line of the paragraph
// the picture follows, else the reply's lines shared out in order among its pictures.
export function captionFor(slot,source,order=0,total=1){
    if(typeof slot.caption==='string')return slot.caption;
    if(slot.anchor?.quote){
        const block=illustrationBlocks(source).find(b=>b.content===slot.anchor.quote)??null,own=dialogueLines(block?.content??slot.anchor.quote);
        if(own.length)return own.at(-1);
    }
    const all=dialogueLines(source);if(!all.length)return '';
    return all[Math.min(all.length-1,Math.max(0,Math.round((order+1)/Math.max(1,total)*all.length)-1))];
}
