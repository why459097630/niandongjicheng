export const chatPrimaryButton = "inline-flex items-center justify-center rounded-full bg-slate-950 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 disabled:cursor-not-allowed disabled:opacity-50";
export const chatSecondaryButton = "inline-flex items-center justify-center rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 disabled:cursor-not-allowed disabled:opacity-50";
export const chatInput = "w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 disabled:bg-slate-100 disabled:text-slate-500";
export const chatBrand = "bg-gradient-to-br from-indigo-500 to-fuchsia-500";

export function SupportMessageBubble({ own, body, time }: { own: boolean; body: string; time: string }) {
  return <div className={`flex ${own ? "justify-end" : "justify-start"}`}>
    <div className="max-w-[85%] sm:max-w-[76%]">
      <div className={"rounded-[18px] px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] " +
        (own ? "rounded-br-md bg-slate-950 text-white" : "rounded-bl-md border border-slate-200 bg-white text-slate-800 shadow-sm")}>
        {body}
      </div>
      <div className={`mt-1 text-[11px] text-slate-500 ${own ? "text-right" : "text-left"}`}>{time}</div>
    </div>
  </div>;
}
