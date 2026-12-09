import { splitTags } from './prompt-order.mjs';

// Romance staging for two people, applied in one tap from the picture editor. Every tag
// here is one NovelAI's tag dictionary knows. `lead` is the one who does the act (the
// hugger, the one who carries, kneels or pins), `partner` the one who receives it.
// `leadKind` picks the lead by default: a boy, a girl, or simply the first person.
// `gap` is how far apart they stand (0 to 1 of the width) and `lift` how much higher
// the lead's centre sits, for a height difference.
export const POSES=[
    {id:'backhug',label:'백허그',camera:'from side, upper body',size:'square',leadKind:'boy',gap:.14,lift:.05,
        shared:'hug from behind, height difference',lead:"source#hug from behind, arms around waist, closed eyes, light smile",partner:'target#hug from behind, light blush, looking to the side'},
    {id:'carry',label:'공주님 안기',camera:'from side, full body',size:'portrait',leadKind:'boy',gap:.1,lift:.04,
        shared:'princess carry, carrying person',lead:'source#princess carry, looking at another, light smile',partner:'target#princess carry, arms around neck, light blush, looking at another'},
    {id:'forehead',label:'이마 맞대기',camera:'from side, close-up',size:'square',leadKind:'',gap:.16,lift:0,
        shared:'forehead-to-forehead, face-to-face',lead:'mutual#forehead-to-forehead, closed eyes, light smile',partner:'mutual#forehead-to-forehead, closed eyes, light blush'},
    {id:'handkiss',label:'손등 키스',camera:'from side, cowboy shot',size:'portrait',leadKind:'boy',gap:.22,lift:-.1,
        shared:'kissing hand',lead:'source#kissing hand, on one knee, hand grab, looking up',partner:'target#kissing hand, standing, light blush, looking down'},
    {id:'chin',label:'턱 들어 올리기',camera:'from side, upper body',size:'square',leadKind:'boy',gap:.16,lift:.06,
        shared:'height difference, face-to-face',lead:"source#hand on another's chin, looking down, smirk",partner:"target#hand on another's chin, looking up, light blush, parted lips"},
    {id:'kabedon',label:'벽에 몰기',camera:'from side, cowboy shot',size:'portrait',leadKind:'boy',gap:.16,lift:.06,
        shared:'kabedon, against wall, height difference',lead:'source#kabedon, hand on wall, leaning forward, looking down',partner:'target#kabedon, against wall, looking up, light blush'},
    {id:'lap',label:'무릎베개',camera:'from above, upper body',size:'landscape',leadKind:'girl',gap:.22,lift:-.04,
        shared:'lap pillow',lead:"source#lap pillow, sitting, looking down, light smile, hand on another's head",partner:'target#lap pillow, lying on lap, closed eyes'},
    {id:'fingers',label:'손깍지',camera:'straight-on, close-up',size:'square',leadKind:'',gap:.18,lift:0,
        shared:'interlocked fingers, holding hands, hand focus, size difference',lead:'mutual#holding hands, interlocked fingers',partner:'mutual#holding hands, interlocked fingers'},
    {id:'cheek',label:'볼 감싸기',camera:'from side, upper body',size:'square',leadKind:'boy',gap:.16,lift:.04,
        shared:'face-to-face, height difference',lead:"source#hand on another's cheek, looking at another, light smile",partner:"target#hand on another's cheek, looking up, light blush"},
    {id:'waltz',label:'왈츠',camera:'from side, full body',size:'portrait',leadKind:'boy',gap:.14,lift:.04,
        shared:'dancing, waltz (dance), holding hands, ballroom',lead:"mutual#dancing, hand on another's waist, looking at another",partner:"mutual#dancing, hand on another's shoulder, looking at another, light smile"},
    {id:'umbrella',label:'우산 같이 쓰기',camera:'from side, cowboy shot',size:'portrait',leadKind:'boy',gap:.16,lift:.05,
        shared:'shared umbrella, rain, height difference',lead:'holding umbrella, looking at another',partner:'looking up, light blush'},
    {id:'shoulder',label:'어깨에 기대기',camera:'from side, upper body',size:'square',leadKind:'girl',gap:.16,lift:-.03,
        shared:'side-by-side, sitting',lead:"head on another's shoulder, closed eyes, light smile",partner:'looking at another, light smile'},
    {id:'kiss',label:'키스 직전',camera:'from side, close-up',size:'square',leadKind:'boy',gap:.14,lift:.03,
        shared:'imminent kiss, face-to-face',lead:"source#imminent kiss, half-closed eyes, hand on another's cheek",partner:'target#imminent kiss, closed eyes, light blush'},
];
const kindOf=prompt=>String(prompt??'').trim().toLowerCase().match(/^(girl|boy|other)\b/)?.[1]??'';
// Who does the act by default: the first person of the pose's kind, else the first person.
export function defaultLead(pose,prompts){
    const found=pose.leadKind?prompts.findIndex(p=>kindOf(p)===pose.leadKind):-1;
    return found>=0?found:0;
}
const key=tag=>tag.trim().toLowerCase();
// Takes the tags an earlier pose added back out, then adds this pose's, without repeating one.
export function swapTags(text,remove,add){
    const gone=new Set(splitTags(remove).map(key)),kept=splitTags(text).filter(tag=>!gone.has(key(tag))),have=new Set(kept.map(key));
    return [...kept,...splitTags(add).filter(tag=>!have.has(key(tag)))].join(', ');
}
// The two people's centres: each keeps their side of the picture, drawn together by the pose.
export function posePlaces(pose,characters,lead,partner){
    const a=characters[lead],b=characters[partner],leadLeft=(a?.x??.4)<=(b?.x??.6);
    const left=.5-pose.gap/2,right=.5+pose.gap/2,clamp=v=>Math.round(Math.max(0,Math.min(1,v))*100)/100;
    return{lead:{x:clamp(leadLeft?left:right),y:clamp(.5-pose.lift)},partner:{x:clamp(leadLeft?right:left),y:clamp(.5+pose.lift)}};
}
