import { cn } from "@/lib/utils";

// Decorative only. The visible name next to each mark is the accessible label.
// Use a single same-origin sprite for the cards and both marquee copies.
const base = import.meta.env.BASE_URL + "host-icons/";

export function HostIcon({ id, className }: { id: string; className?: string }) {
  const size = cn("shrink-0", id === "droid" && "rounded-[22%]", className);
  if (id === "auggie") {
    return <img src={base + "auggie.png"} alt="" className={cn(size, "rounded-[22%]")} />;
  }
  return (
    <svg aria-hidden="true" focusable="false" fill="currentColor" className={size}>
      <use href={base + "hosts.svg#" + id} />
    </svg>
  );
}
