import { useEffect, useRef } from "react";

export function useDepth() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const root=ref.current?.closest<HTMLElement>(".if-view");
    const panel=root?.closest<HTMLElement>(".ip");
    if (!root || !panel || typeof matchMedia !== "function") return;
    const reduced=matchMedia("(prefers-reduced-motion: reduce)");
    let frame=0, x=0, y=0;
    function paint() {
      frame=0;
      root!.style.setProperty("--dx",x+"px");
      root!.style.setProperty("--dy",Math.min(12,y+panel!.scrollTop/80)+"px");
    }
    function schedule() {
      if (!frame) frame=requestAnimationFrame(paint);
    }
    function move(e:PointerEvent) {
      const viewport=document.documentElement;
      if (!viewport.clientWidth || !viewport.clientHeight) return;
      x=(e.clientX/viewport.clientWidth-.5)*16;
      y=(e.clientY/viewport.clientHeight-.5)*12;
      schedule();
    }
    function detach(){
      root!.removeEventListener("pointermove",move);
      panel!.removeEventListener("scroll",schedule);
      cancelAnimationFrame(frame);
      frame=0;
    }
    function sync(){
      detach();
      const sleep=document.hidden || reduced.matches || !!root!.closest('[inert],[hidden],[aria-hidden=true]');
      root!.toggleAttribute("data-rest",sleep);
      if(!sleep){
        root!.addEventListener("pointermove",move,{passive:true});
        panel!.addEventListener("scroll",schedule,{passive:true});
      }
    }
    const observer=new MutationObserver(sync);
    for(let n:HTMLElement|null=panel;n;n=n.parentElement) observer.observe(n,{attributeFilter:["hidden","aria-hidden","inert"]});
    document.addEventListener("visibilitychange",sync);
    reduced.addEventListener("change",sync);
    sync();
    return ()=>{
      detach();
      observer.disconnect();
      document.removeEventListener("visibilitychange",sync);
      reduced.removeEventListener("change",sync);
    };
  },[]);
  return ref;
}
