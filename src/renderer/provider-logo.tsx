import {useState} from 'react';
import {PROVIDER_NAMES,type Provider} from '../shared/desktop';

// Keep these five filenames closed: never turn a session ID, title or a path supplied
// by a provider into an image request. No remote URLs, tracking or data: exceptions.
const marks:Record<Provider,{file:string;short:string}>={
  codex:{file:'codex.png',short:'Cx'},dsh:{file:'dsh.png',short:'DS'},
  grokbot:{file:'grokbot.png',short:'G'},antigravity:{file:'antigravity.png',short:'AG'},
  claude:{file:'claude.png',short:'Cl'},
};
type Props={provider:Provider;size?:number;className?:string;labelled?:boolean;x?:number;y?:number};

/** A transparent, unmodified app icon, not a brand-coloured recreation. Also works inside an SVG scene. */
export function ProviderLogo({provider,size=22,className='',labelled=false,x,y}:Props){
  const [failed,setFailed]=useState<Provider|null>(null);
  const name=PROVIDER_NAMES[provider],mark=marks[provider],missing=failed===provider;
  return <svg className={'provider-logo '+className} data-provider={provider} data-mark={missing?'abbreviation':'local-app'}
    width={size} height={size} x={x} y={y} viewBox="0 0 32 32" focusable="false"
    role={labelled?'img':undefined} aria-label={labelled?name:undefined} aria-hidden={!labelled}>
    {missing?<g><rect x="1" y="1" width="30" height="30" rx="8" fill="#eff1f5"/>
      <text x="16" y="21" textAnchor="middle" fontFamily="system-ui, sans-serif" fontSize="15" fontWeight="650" fill="#415267">{mark.short}</text></g>
      :<image href={'./provider-marks/'+mark.file} x="0" y="0" width="32" height="32" preserveAspectRatio="xMidYMid meet"
        onError={()=>setFailed(provider)}/>}
  </svg>;
}
