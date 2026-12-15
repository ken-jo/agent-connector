import { useEffect, useState } from "react";

/** Pin the most recent heading while reading long sections between anchors. */
export function useScrollSpy(ids: string) {
  const [active, setActive] = useState("");
  useEffect(() => {
    if (!ids) return;
    const nodes = ids.split(" ").map(id => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
    let frame = 0;
    const update = () => {
      frame = 0;
      const end = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      const current = end ? nodes.at(-1) : nodes.filter(el => el.getBoundingClientRect().top <= 164).at(-1);
      setActive((current ?? nodes[0])?.id ?? "");
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [ids]);
  return active;
}
