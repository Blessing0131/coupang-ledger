"use client";

import { useEffect } from "react";

/**
 * 주소의 #이름(예: /costs#option-123, /purchases#fx-daily)으로 들어오면 그 칸을 펼치고 그 위치로 내려 준다.
 * 접힌 칸(details) 안에 있으면 바깥 칸까지 모두 펼친다. 알림에서 누르고 들어왔을 때 바로 고칠 곳이 보이게 하려는 것.
 */
export default function HashTarget() {
  useEffect(() => {
    function reveal() {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id) return;
      const target = document.getElementById(id);
      if (!target) return;
      for (let node: HTMLElement | null = target; node; node = node.parentElement) {
        if (node instanceof HTMLDetailsElement) node.open = true;
      }
      requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
    }
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);
  return null;
}
