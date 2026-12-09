import { MODELS } from '../plugin/core.mjs';

const TAGS='lowercase English tags separated by commas, spaces instead of underscores, one visible fact per tag';
const BANNED='names, story terms, mood words, quality, style or artist tags, and no negations: leave absent things out';
const COUNT='prompt begins with the subject count (1girl, 1boy, 2girls, no humans), then place, time, weather, light and key props';
// How the chat model should word image prompts for each NovelAI model. V4.5
// follows Danbooru tags, reads little prose and has a small token budget shared
// by every prompt; V5 also follows plain sentences. Only the active model's rule is sent.
// A man is drawn as a man: no tags that give him a woman's face, hair or body unless
// the library says so, and no added muscle either: his own build stays as written.
export const MALE_RULE='A male character stays male: never add like female, feminine, girly, androgynous, effeminate, trap or otoko no ko unless his library entry already has it; a slender, pretty or gentle man keeps a man\'s face, hair and build. Do not add muscle or a rugged look he does not have either.';
const EARS=' Ears red from a blush are "flushed ears", never "red ears", which is drawn as red animal ears; write "red ears" only for animal ears that are red.';
export function writingRule(model){
    const {family,characters}=MODELS[model];
    if(family===5)return `IMAGE PROMPT STYLE (NovelAI V5): this model follows Danbooru tags and plain English. Write concrete attributes as ${TAGS} (from side, cowboy shot, sitting, blush, white shirt, indoors, night, rain, backlighting), then add one or two short plain sentences for what tags cannot say: who is where, who does what to whom, how they are arranged. In a sentence refer to a person by role, build or side (the taller man, the girl on the left), never by name and never by hair, eye or clothing colour: a colour in the shared prompt spreads to everyone in the picture, so colours stay in each person's own action. No ${BANNED}. ${COUNT}, then one sentence for the shared action. action begins with girl, boy or other, then pose, expression, gaze and contact; for an act between characters you may tag both sides: source#hug on the doer, target#hug on the receiver, mutual#hug when both do it. At most ${characters} featured characters; pos may be any value from 0 to 1 and must agree with the sentences. ${MALE_RULE}${EARS}`;
    return `IMAGE PROMPT STYLE (NovelAI V4.5): this model follows Danbooru tags and reads little prose. Write prompt, action, outfit and appearance as ${TAGS}, using the established tag where one exists (from side, cowboy shot, looking at another, hand on another's shoulder, holding hands, sitting, arms crossed, blush, open mouth, white shirt, pleated skirt, indoors, bedroom, night, rain, backlighting). No sentences, ${BANNED}. ${COUNT}. action begins with girl, boy or other, then pose, expression, gaze and contact. For an act between characters, tag both sides: source#hug on the doer, target#hug on the receiver, mutual#hug when both do it. All prompts together fit about 500 tokens: keep only the tags that decide the picture. At most ${characters} featured characters; pos snaps to a 5 x 5 grid. ${MALE_RULE}${EARS}`;
}
// Who the player is and when they appear. The player's character is named when known;
// "visible" lets them into any moment they are present in, "pov" keeps them behind the camera.
export function playerRule(config,detailed=false){
    const who=config.playerName?`${config.playerName} (the player's character)`:'the player';
    const Who=who[0].toUpperCase()+who.slice(1);
    if(config.playerMode==='pov')return detailed?`${Who} is off-camera: exclude them from visible character slots; use only explicitly supported visible fragments.`:`${Who} is off-camera; do not give them a visible character slot.`;
    if(config.playerMode==='visible')return `${Who} may be depicted whenever present in the moment.`;
    return `Include ${who} only when visibly present.`;
}
// What the chat model needs to know about saved people on every reply: who is registered,
// boy or girl, their default outfit and profiles. Their saved look is added to the picture
// automatically, so it is not sent (it can run to thousands of characters per person).
export function libraryBrief(library,withIds=false){
    return (library??[]).map(x=>{
        const kind=String(x.appearance??'').match(/^\s*(girl|boy|other)\b/i)?.[1]?.toLowerCase();
        return{...(withIds?{id:x.id}:{}),name:x.name,...(kind?{kind}:{}),...(x.outfit?{outfit:x.outfit}:{}),...(x.player?{player:true}:{}),
            ...(x.profiles?.length?{profiles:x.profiles.map(p=>({id:p.id,name:p.name,...(p.condition?{condition:p.condition}:{}),...(p.outfit?{outfit:p.outfit}:{})}))}:{})};
    });
}
// NovelAI's own Undesired Content presets (the same text for V5 and V4.5).
const HEAVY='lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page';
export const UC_PRESETS=[['NovelAI 기본 UC',HEAVY],['인물 중심 UC',`${HEAVY}, @_@, mismatched pupils, glowing eyes, bad anatomy`]];
// Adds a preset to what is already written, without repeating a tag.
export function mergeTags(preset,existing){
    const list=value=>String(value??'').split(',').map(tag=>tag.trim()).filter(Boolean),have=new Set(list(preset).map(tag=>tag.toLowerCase()));
    return [...list(preset),...list(existing).filter(tag=>!have.has(tag.toLowerCase()))].join(', ');
}
// Details image models drop unless told: sent with every plan, whatever the template.
export const VISIBLE_DETAIL='VISIBLE DETAIL: name clothing exactly (garment type, colour, material, legwear, accessories) and keep it identical in every picture while it is worn; show height and build differences between people when they are visible (height difference, size difference, tall male, petite, broad shoulders); for movement or a fight add dynamic pose, motion blur or speed lines and say which way the force goes; weather marks the people in it (rain: wet hair, wet clothes; wind: hair and clothes blowing); carry lasting changes from the story (injuries, bandages, tattoos, cut hair) into every later picture; feelings show as visible tags, not mood words: gaze (eye contact, looking at another, looking away, averting eyes, looking down), face (light blush, tears, light smile, frown, parted lips, closed eyes), touch (holding hands, interlocked fingers, hand on another\'s cheek, hand on another\'s waist, head on another\'s shoulder, hug from behind, forehead-to-forehead, imminent kiss).';

// How a camera is chosen: where the people are, then a viewpoint a real camera
// could take there, then the shot size. Shared by every scene-writing prompt.
export const CAMERA_RULE='camera, decided in this order: (a) who must be visible and what must show (faces, the action, the key prop), then where each person is and how they are posed: standing, sitting, kneeling, lying, facing whom; (b) a viewpoint a real camera could take from there that hides no needed face or point of contact and leaves no one hidden behind a body or furniture: it cannot sit under a bed, floor or water, inside a wall, or behind a back whose face matters; (c) only then the shot size that fits everyone. Use dramatic angles whenever the camera can really stand there; the limits below only rule out views it cannot take. Walking away, gazing at a view or showing a back: from behind. A looming, towering or threatening figure on their feet: from below. Someone small, alone or overwhelmed: from above. A crowd, a battle or a large place: wide shot. One face, a hand or a small object that carries the moment: close-up. Staging limits: two people lying side by side: from above (from the side the near body hides the far one; from below is impossible). One person lying: from above, or from side at bed height. One lying and one leaning over them: from above, a high angle beside them. Sitting face to face or across a table: from side or a three quarter view, never from behind one of them. Walking together: straight-on or a three quarter view. Embrace, kiss or handshake: from side with both profiles. In a bathtub, hot spring or pool: from above, or from side at water level, never from below. Never pick an angle that hides the action, and do not default to a front view. Write one viewpoint tag (from side, three quarter view, from above, from below, from behind, straight-on, pov) and one shot tag (close-up, upper body, cowboy shot, full body, wide shot); camera holds nothing else. size is the canvas that fits it: portrait for standing or single figures, landscape for lying, side-by-side groups or wide scenery, square for a close two-person shot.';
export const CAMERA_RULE_SHORT='camera: first place everyone (standing, sitting, lying, facing whom), then take a viewpoint a real camera could reach that hides no needed face or contact, then the shot size. Use dramatic angles wherever the camera can really stand: walking away: from behind; looming figure on their feet: from below; someone small or alone: from above; crowd or large place: wide shot; a face or small object: close-up. Limits: lying side by side: from above; one person lying: from above or from side at bed height, never from below; sitting face to face: from side or three quarter view; embrace or kiss: from side; bathtub or pool: from above or from side at water level, never from below; across a table: from side, not from behind one of them. One viewpoint tag (from side, three quarter view, from above, from below, from behind, straight-on, pov) and one shot tag (close-up, upper body, cowboy shot, full body, wide shot).';
