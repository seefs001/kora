window.__ModuleLoader__.load({id:"dsh-live-ui",factory(w){const t=w("react");let N=null;try{N=w("@deepseek-ai/dsh-client-ui-primitives")}catch{}const i=t.createElement,re="conversation.chat.markdown.fence",te="liveUi",ne=60,ye=/(?:^|[\s,;])(?:frameless|bare|minimal|no-?shell|chrome\s*[:=]\s*false|shell\s*[:=]\s*false)(?:$|[\s,;])/i,se={"data-text-interaction-exclude":""},ie={title:"Live UI",streaming:"Streaming…",preview:"Preview",code:"Code",reset:"Reset",copyCode:"Copy source",copied:"Copied",copyFailed:"Copy failed",draftFilled:"Draft filled, review and press Enter to send",openFileFallback:"File path copied",stateResetNotice:"Interactive state was reset, please try again",renderError:"Unable to render Live UI",showCode:"View source",prev:"Previous",next:"Next",stepOf:"Step {current} of {total}",doneOf:"{done} / {total} done",searchPlaceholder:"Filter rows…",noRows:"No matching rows",removed:"Removed",added:"Added",before:"Before",after:"After",diffTruncated:"Showing first 250 changed lines ({count} omitted)"},ve={title:"实时交互界面",streaming:"流式构建中…",preview:"预览",code:"源码",reset:"重置",copyCode:"复制源码",copied:"已复制",copyFailed:"复制失败",draftFilled:"已填入输入框草稿，确认后按回车发送",openFileFallback:"已复制文件路径",stateResetNotice:"交互状态已重置，请重新操作",renderError:"无法渲染交互界面",showCode:"查看源码",prev:"上一步",next:"下一步",stepOf:"第 {current} / {total} 步",doneOf:"已完成 {done} / {total}",searchPlaceholder:"筛选行…",noRows:"无匹配行",removed:"已删除",added:"已新增",before:"修改前",after:"修改后",diffTruncated:"仅显示前 250 行变更（其余 {count} 行已省略）"};let ge=0;function xe(){if(typeof globalThis<"u"&&typeof globalThis.crypto?.randomUUID=="function")return globalThis.crypto.randomUUID().replace(/-/g,"").slice(0,24);if(typeof globalThis<"u"&&typeof globalThis.crypto?.getRandomValues=="function"){const f=new Uint8Array(12);return globalThis.crypto.getRandomValues(f),Array.from(f,y=>y.toString(16).padStart(2,"0")).join("")}return`${Date.now().toString(36)}${Math.random().toString(36).slice(2,10)}`}function B(f){return N?.writeClipboard?N.writeClipboard(f):typeof navigator<"u"&&navigator.clipboard?.writeText?navigator.clipboard.writeText(f).then(()=>!0,()=>!1):Promise.resolve(!1)}function oe(f){return encodeURIComponent(f).replace(/%3A/gi,":")}function Re(f){if(typeof f!="string")return"";const y=/(?:^|[\s,;])title\s*[:=]\s*(?:"([^"]+)"|'([^']+)'|([^\s,;]+))/i.exec(f);return(y?.[1]||y?.[2]||y?.[3]||"").trim()}return{inject:["slots","locale"],apply(f){f.effect(()=>f.locale.register(te,{en:ie,zh:ve}),"live-ui: locale");const y={current:null};f.inject?.(["sidebarRight"],s=>{y.current=s.sidebarRight,s.effect(()=>()=>{y.current===s.sidebarRight&&(y.current=null)},"live-ui: sidebarRight")});let v=null,$=null,E=null,K=!1;const ae=xe(),C=new Set;function le(){if(typeof w.syncChunk!="function")return null;const s=w.syncChunk("./client.compiler.js"),d=w.syncChunk("./client.sandbox.js"),l=w.syncChunk("./client.renderer.js");return s&&d&&l?{compiler:s,sandbox:d,renderer:l}:null}function ke(){if(v)return Promise.resolve(v);const s=le();return s?(v=s,Promise.resolve(v)):(!$&&typeof w.async=="function"&&($=Promise.all([w.async("./client.compiler.js"),w.async("./client.sandbox.js"),w.async("./client.renderer.js")]).then(([d,l,m])=>{if(!K&&d&&l&&m){v={compiler:d,sandbox:l,renderer:m};const h=[...C];C.clear();for(const p of h)try{p()}catch{}return v}return $=null,C.clear(),null}).catch(()=>($=null,C.clear(),null))),$||Promise.resolve(null))}function V(s){return K||!s?.createSandboxPool?null:(E||(E=s.createSandboxPool({clientId:ae})),E)}f.effect(()=>()=>{K=!0,C.clear(),E&&(E.destroy(),E=null)},"live-ui: dispose sandbox pool");function de(s,d,l,m){const h=y.current;if(!h||typeof h.openResource!="function"||typeof l!="string")return!1;const p=l.trim();if(!p)return!1;const A=p.startsWith("/")||/^[a-zA-Z]:[\\/]/.test(p)||/^dshfs:\/\/(?:fs|ro|run)(?:\/|$)/u.test(p)||p.startsWith("~/");let F=p;for(;F.startsWith("./");)F=F.slice(2);const j=A?p:d?`${String(d).replace(/[\\/]+$/,"")}/${F}`:"";if(!j||!s)return!1;const o=j.replace(/\\/g,"/").split("/").map(oe),ce=["dsh-resource:","","file","session",oe(s),...o].join("/"),R={},c=Number.isInteger(m?.line)?m.line:void 0,M=Number.isInteger(m?.column)?m.column:void 0;return c!=null&&(R.params=M!=null?{line:c,column:M}:{line:c}),h.openResource(ce,Object.keys(R).length?R:void 0),!0}function Ce(){const[,s]=t.useState(0);if(t.useEffect(()=>{if(v)return;const d=()=>s(l=>l+1);return C.add(d),ke(),()=>{C.delete(d)}},[]),!v){const d=le();d&&(v=d)}return v}function Se({renderFactorySlot:s,code:d,fallback:l}){const[m,h]=t.useState(!1),p=t.useCallback(()=>h(!0),[]);return m||typeof s!="function"||typeof d!="string"?i("div",{className:"dsh-lui-code-stage"},l):i("div",{className:"dsh-lui-code-stage"},s("code.viewer",{code:d,path:"live-ui.jsx",wrap:!0,partial:!1,onLoadFailure:p},{fallback:l}))}function Te({code:s,meta:d,streaming:l,children:m,sessionId:h,useSessions:p,inputActions:A,renderFactorySlot:F,t:j}){const o=t.useCallback((e,n)=>{if(typeof j=="function"){const r=j(e,n);if(r&&r!==e)return r}const a=ie[e]||e;return n?a.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g,(r,g,u)=>{const _=g||u;return n[_]!=null?String(n[_]):""}):a},[j]),R=(typeof p=="function"?p:()=>"")(e=>e.byId?.[h]?.cwd??"")??"",c=Ce(),M=typeof d=="string"&&ye.test(d),ue=t.useMemo(()=>Re(d),[d]),S=t.useRef("");S.current||(S.current=`lui_${ae}_${++ge}`);const W=t.useRef(0),fe=t.useRef(0),U=t.useRef(null),G=t.useRef(!!l);G.current=!!l;const b=t.useRef(null),H=t.useRef(0),z=t.useRef(null),L=t.useRef(null),Ne=t.useRef(0),[I,Z]=t.useState("preview"),[Ee,J]=t.useState(!1),[Fe,pe]=t.useState(!1),[k,Q]=t.useState(null),[x,P]=t.useState(()=>({phase:l?"streaming-empty":"booting",tree:null,error:"",title:ue})),T=t.useCallback((e,n)=>{const a=++Ne.current;Q({id:a,text:e,tone:n||"success"})},[]),X=t.useCallback(e=>{if(!(!e||typeof e!="object")){if(e.kind==="copy"){const n=typeof e.text=="string"?e.text:"";B(n).then(a=>{T(o(a?"copied":"copyFailed"),a?"success":"warning")});return}if(e.kind==="openFile"){const n=typeof e.path=="string"?e.path:"",a=Number.isInteger(e.line)?e.line:Number.isInteger(e.opts?.line)?e.opts.line:void 0,r=Number.isInteger(e.column)?e.column:Number.isInteger(e.opts?.column)?e.opts.column:void 0;if(de(h,R,n,{line:a,column:r}))return;const g=a!=null?`${n}:${a}`:n;B(g).then(u=>{T(o(u?"openFileFallback":"copyFailed"),u?"success":"warning")});return}if(e.kind==="fillPrompt"){const n=typeof e.text=="string"?e.text:"";if(!n)return;if(typeof A?.setDraft=="function"){A.setDraft(n),T(o("draftFilled"),"success");return}B(n).then(a=>{T(o(a?"copied":"copyFailed"),a?"success":"warning")})}}},[h,R,A,T,o]),he=t.useRef(X);he.current=X;const D=t.useRef(o);D.current=o;const Y=t.useRef(T);Y.current=T;const O=t.useRef(!0);t.useEffect(()=>(O.current=!0,()=>{O.current=!1,b.current&&clearTimeout(b.current),L.current&&clearTimeout(L.current)}),[]),t.useEffect(()=>{if(!k||N?.Toast)return;const e=setTimeout(()=>{O.current&&Q(n=>n&&n.id===k.id?null:n)},2600);return()=>clearTimeout(e)},[k]),t.useEffect(()=>{if(!c)return;const e=V(c.sandbox);if(!e)return;const n=S.current,a=e.mount(n,r=>{if(!(!r||typeof r!="object")){if(r.type==="render"){if(typeof r.seq=="number"){if(r.seq<fe.current)return;fe.current=r.seq}r.tree!==void 0&&(U.current=r.tree),typeof r.dirty=="boolean"&&J(r.dirty);const g=U.current;if(P(u=>({...u,phase:g!=null?"ready":G.current?"streaming-empty":"ready",tree:g,error:""})),r.recovered&&!r.stateRestored&&Y.current(D.current("stateResetNotice"),"warning"),Array.isArray(r.intents))for(const u of r.intents)he.current(u)}else if(r.type==="error"){if(typeof r.seq=="number"&&r.seq<W.current)return;const g=r.errorKind==="engine_unavailable"||r.status===503;if(G.current&&!g){if(U.current!=null)return;P(u=>({...u,phase:"streaming-empty"}));return}P(u=>({...u,phase:"error",tree:U.current,error:typeof r.error=="string"?r.error:D.current("renderError")}))}}});return()=>{a(),e.dispose(n)}},[c]);const q=t.useRef(null);q.current=(e,n)=>{if(!c)return;const a=V(c.sandbox);if(!a||typeof c.compiler?.compileLiveUi!="function")return;const r=c.compiler.compileLiveUi(typeof e=="string"?e:"",{streaming:n});if(r&&r.ok){r.title&&P(_=>_.title===r.title?_:{..._,title:r.title});const u=++W.current;a.update(S.current,r.code,u,{repaired:!!r.repaired});return}if(n){U.current==null&&P(u=>u.phase==="streaming-empty"?u:{...u,phase:"streaming-empty"});return}const g=r?.error?r.line?`L${r.line}: ${r.error}`:r.error:D.current("renderError");P(u=>({...u,phase:"error",tree:U.current,error:g}))},t.useEffect(()=>{if(!c)return;const e=typeof s=="string"?s:"";if(!l){b.current&&(clearTimeout(b.current),b.current=null),z.current=null,H.current=Date.now(),q.current?.(e,!1);return}const n=Date.now(),a=n-H.current;a>=ne?(b.current&&(clearTimeout(b.current),b.current=null),z.current=null,H.current=n,q.current?.(e,!0)):(z.current=e,b.current||(b.current=setTimeout(()=>{b.current=null;const r=z.current;z.current=null,H.current=Date.now(),r!==null&&q.current?.(r,G.current)},Math.max(8,ne-a))))},[c,s,l]);const je=t.useCallback((e,n)=>{if(!c||!e)return;const a=V(c.sandbox);a&&(J(!0),a.dispatchEvent(S.current,e,n,++W.current))},[c]),Ue=t.useCallback(()=>{if(!c)return;const e=V(c.sandbox);e&&(J(!1),e.reset(S.current,++W.current))},[c]),Le=t.useCallback(()=>{B(typeof s=="string"?s:"").then(n=>{if(O.current){if(!n){Y.current(D.current("copyFailed"),"warning");return}pe(!0),L.current&&clearTimeout(L.current),L.current=setTimeout(()=>{L.current=null,O.current&&pe(!1)},1400)}})},[s]),ee=x.title||ue||o("title"),me=c?.renderer?.LiveUiRenderer,be=N?.SegmentedControl,we=N?.Toast,Ie=!M&&i("header",{className:"dsh-lui-head"},i("div",{className:"dsh-lui-head-left"},i("span",{className:"dsh-lui-dot","data-streaming":l?"1":"0","aria-hidden":"true"}),i("span",{className:"dsh-lui-head-title",title:ee},ee),l&&i("span",{className:"dsh-lui-head-stream"},o("streaming"))),i("div",{className:"dsh-lui-head-actions",...se},Ee&&i("button",{type:"button",className:"dsh-lui-chrome-btn",onClick:Ue},o("reset")),be?i(be,{id:`dsh-lui-mode-${S.current}`,value:I,label:ee,options:[{value:"preview",label:o("preview")},{value:"code",label:o("code")}],onChange:Z}):i("div",{className:"dsh-lui-mode-bar",role:"radiogroup"},i("button",{type:"button",role:"radio",className:"dsh-lui-mode-btn","aria-checked":I==="preview","data-active":I==="preview"?"1":void 0,onClick:()=>Z("preview")},o("preview")),i("button",{type:"button",role:"radio",className:"dsh-lui-mode-btn","aria-checked":I==="code","data-active":I==="code"?"1":void 0,onClick:()=>Z("code")},o("code"))),i("button",{type:"button",className:"dsh-lui-chrome-btn",onClick:Le},Fe?`✓ ${o("copied")}`:o("copyCode")))),Pe=!l&&x.phase==="error"&&i("div",{className:"dsh-lui-error",role:"alert"},i("div",{className:"dsh-lui-error-msg"},i("strong",null,o("renderError")),x.error?i("span",null,x.error):null),i("button",{type:"button",className:"dsh-lui-chrome-btn",...se,onClick:()=>Z("code")},o("showCode"))),_e=me?x.tree!=null?i(me,{tree:x.tree,onEvent:je,onAction:X,openFile:(e,n)=>de(h,R,e,n),cwd:R,t:o}):x.phase==="streaming-empty"||x.phase==="booting"?i("div",{className:"dsh-lui-empty"},o("streaming")):null:i("div",{className:"dsh-lui-empty"},o("streaming"));return i("section",{className:"dsh-lui-root","data-dsh-live-ui-state":x.phase,"data-dsh-live-ui-streaming":l?"1":"0","data-frameless":M?"1":void 0},Ie,I==="code"?i(Se,{renderFactorySlot:F,code:s,fallback:m||i("pre",{className:"dsh-lui-raw-pre"},i("code",null,typeof s=="string"?s:""))}):i("div",{className:"dsh-lui-stage"},Pe,_e),k&&(we?i(we,{key:`lui-toast-${k.id}`,text:k.text,tone:k.tone==="warning"?void 0:"success",onDone:()=>Q(null)}):i("div",{className:"dsh-lui-toast-fallback",role:"status"},k.text)))}f.slots.inject(re,()=>[f.slots.register({name:re,key:"live-ui",id:"dsh-live-ui",order:-20,locale:te},Te)])}}},meta:()=>({stylesheets:{"client.css":{text:()=>`
.dsh-lui-root {
  position: relative;
  min-width: 0;
  margin: 8px 0;
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, .5px) var(--dsw-alias-border-l2);
  overflow: hidden;
  container-type: inline-size;
}
.dsh-lui-root[data-frameless="1"] {
  background: transparent;
  box-shadow: none;
  border-radius: 0;
  overflow: visible;
}
.dsh-lui-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  padding: 6px 10px 6px 12px;
  background: var(--dsw-alias-markdown-code-block-banner);
  border-bottom: var(--dsh-hairline-width, .5px) solid var(--dsw-alias-border-l1);
}
.dsh-lui-head-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
}
.dsh-lui-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-state-done-primary, var(--dsw-alias-brand-primary));
}
.dsh-lui-dot[data-streaming="1"] {
  background: var(--dsw-alias-brand-primary);
  animation: dsh-lui-pulse 1.2s ease-in-out infinite;
}
@keyframes dsh-lui-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.8); }
}
.dsh-lui-head-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.dsh-lui-head-stream {
  flex: none;
  font-size: 11px;
  color: var(--dsw-alias-brand-text, var(--dsw-alias-brand-primary));
}
.dsh-lui-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.dsh-lui-chrome-btn {
  padding: 3px 8px;
  border-radius: var(--dsw-radius-xs, 6px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 16px;
  cursor: pointer;
}
.dsh-lui-chrome-btn:focus-visible,
.dsh-lui-mode-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dsh-lui-mode-bar {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--dsw-radius-xs, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
}
.dsh-lui-mode-btn {
  padding: 2px 7px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.dsh-lui-mode-btn[data-active="1"] {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsh-lui-stage {
  padding: 14px;
  min-width: 0;
}
.dsh-lui-root[data-frameless="1"] > .dsh-lui-stage {
  padding: 2px 0;
}
.dsh-lui-code-stage {
  min-width: 0;
}
.dsh-lui-code-stage:has([data-code-viewer], [data-code-viewer-loading]) {
  display: flex;
  flex-direction: column;
  height: clamp(200px, 44dvh, 460px);
  background: var(--dsw-alias-markdown-code-block);
}
.dsh-lui-raw-pre {
  margin: 0;
  padding: 12px 14px;
  overflow-x: auto;
  background: var(--dsw-alias-markdown-code-block);
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  line-height: 1.5;
}
.dsh-lui-empty {
  padding: 18px 8px;
  text-align: center;
  font-size: 12.5px;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-lui-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  padding: 9px 12px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 42%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
}
.dsh-lui-error-msg {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  word-break: break-word;
}
.dsh-lui-error-msg strong {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-lui-toast-fallback {
  position: sticky;
  bottom: 8px;
  margin: 0 12px 10px;
  padding: 6px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}
@media (hover: hover) {
  .dsh-lui-chrome-btn:hover,
  .dsh-lui-mode-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
@container (max-width: 460px) {
  .dsh-lui-head {
    flex-wrap: wrap;
    padding: 6px 10px;
  }
  .dsh-lui-head-actions {
    width: 100%;
    justify-content: flex-end;
  }
  .dsh-lui-stage {
    padding: 10px;
  }
}
@media (max-width: 600px) {
  .dsh-lui-head {
    flex-wrap: wrap;
  }
}
`}}})});
