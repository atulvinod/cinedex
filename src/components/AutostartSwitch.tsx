import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { api } from "../api";
import { toastError } from "../store";

/** On/off for starting Cinedex in the tray at Windows sign-in, to carry on indexing. */
export function AutostartSwitch({ label, small }: { label: string; small?: boolean }) {
  const qc = useQueryClient();
  const { data: on = false } = useQuery({ queryKey: ["autostart"], queryFn: api.getAutostart, staleTime: Infinity });
  const toggle = () =>
    api
      .setAutostart(!on)
      .then(() => qc.invalidateQueries({ queryKey: ["autostart"] }), toastError);
  return (
    <button role="switch" aria-checked={on} onClick={toggle} className="flex items-center gap-2.5 text-left">
      <span className={clsx("relative h-5 w-9 shrink-0 rounded-full transition-colors", on ? "bg-violet-600" : "bg-zinc-700")}>
        <span className={clsx("absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left]", on ? "left-[18px]" : "left-0.5")} />
      </span>
      <span className={small ? "text-xs text-zinc-300" : "text-sm text-zinc-300"}>{label}</span>
    </button>
  );
}
