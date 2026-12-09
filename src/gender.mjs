import { splitTags } from './prompt-order.mjs';

// Tags that give a man a woman's face, hair or body. On a male character they stay
// only where the user wrote them (his library entry or profile); when a model adds
// them on its own they are taken out again. A slender or pretty man stays a man.
const FEMINIZING=/^(?:like (?:a )?(?:female|woman|girl)|feminine(?: (?:male|man|boy|face|body|features|eyes|figure))?|girly|girlish|androgynous|effeminate|trap|otoko no ko|otokonoko|femboy|feminization)$/i;
const bare=tag=>String(tag).toLowerCase().replace(/^\s*-?[\d.]+::\s*|\s*::\s*$/g,'').replace(/^[\s{[(]+|[\s}\])]+$/g,'').trim();
export const isFeminizing=tag=>FEMINIZING.test(bare(tag));
// The feminizing tags among the user's own words.
export const wantedTags=(...texts)=>new Set(texts.flatMap(text=>splitTags(text)).filter(isFeminizing).map(bare));
// The text without feminizing tags, except those in `keep`. Untouched when there are none.
export function unfeminize(text,keep=new Set()){
    const tags=splitTags(text),kept=tags.filter(tag=>!isFeminizing(tag)||keep.has(bare(tag)));
    return kept.length===tags.length?String(text??''):kept.join(', ');
}
export const isMale=prompt=>/^\s*(?:\d*\s*)?boys?\b/i.test(String(prompt??''));
// The shared prompt of a scene with a man in it. A tag there reaches everyone in the
// picture, so it stays only when the main prompt or the visual direction asks for it;
// one man's own entry keeps it in his own character prompt instead.
export function unfeminizeScene(prompt,characters,config){
    if(!(characters??[]).some(c=>isMale(c.prompt)))return String(prompt??'');
    return unfeminize(prompt,wantedTags(config.style,config.direction));
}
// A card that plainly says he looks like a woman or dresses as one.
export const cardSaysFeminine=text=>/여자\s*(?:같|처럼)|여성스러|여장|중성적|계집애\s*같|feminine|girlish|androgynous|cross-?dress|looks like a (?:girl|woman)/i.test(String(text??''));
