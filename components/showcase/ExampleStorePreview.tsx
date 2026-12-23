"use client";

import { useState } from "react";
import Image from "next/image";

const EXAMPLE_SCREENS = [
  {
    key: "store-home",
    label: "Store",
    title: "Customer store page",
    src: "/builder-examples/luna-beauty-studio/store-home.jpg",
  },
  {
    key: "store-profile",
    label: "Profile",
    title: "Business profile",
    src: "/builder-examples/luna-beauty-studio/store-profile.jpg",
  },
  {
    key: "service-detail",
    label: "Service",
    title: "Service detail",
    src: "/builder-examples/luna-beauty-studio/service-detail.jpg",
  },
  {
    key: "chat",
    label: "Chat",
    title: "Customer chat",
    src: "/builder-examples/luna-beauty-studio/chat.jpg",
  },
  {
    key: "updates",
    label: "Updates",
    title: "Business updates",
    src: "/builder-examples/luna-beauty-studio/updates.jpg",
  },
  {
    key: "appointments",
    label: "Bookings",
    title: "Booking management",
    src: "/builder-examples/luna-beauty-studio/appointments.jpg",
  },
  {
    key: "appointment-detail",
    label: "Detail",
    title: "Booking detail",
    src: "/builder-examples/luna-beauty-studio/appointment-detail.jpg",
  },
] as const;

type ExampleStorePreviewProps = {
  variant?: "builder" | "home";
};

export default function ExampleStorePreview({ variant = "builder" }: ExampleStorePreviewProps) {
  const [activePreview, setActivePreview] = useState<(typeof EXAMPLE_SCREENS)[number]["key"]>("store-home");
  const activeScreen = EXAMPLE_SCREENS.find((screen) => screen.key === activePreview) ?? EXAMPLE_SCREENS[0];
  const isHome = variant === "home";

  return (
    <section
      aria-label="Example store preview"
      className={isHome
        ? "w-full max-w-[420px] rounded-[28px] border border-white/80 bg-white/75 p-4 shadow-[0_24px_60px_rgba(15,23,42,0.12)] backdrop-blur-xl sm:p-5"
        : "w-full max-w-[560px] border-l border-slate-100 pl-14"}
    >
      <div className={isHome ? "mb-4" : "mb-6"}>
        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">
          Example store
        </div>
        <h2 className={isHome
          ? "mt-1 text-xl font-semibold tracking-[-0.04em] text-slate-950"
          : "mt-2 text-2xl font-semibold tracking-[-0.04em] text-slate-950"}
        >
          Luna Beauty Studio
        </h2>
        {!isHome && (
          <p className="mt-3 max-w-[420px] text-sm leading-6 text-slate-500">
            Explore a sample customer hub with services, chat, updates, and booking management. Merchants can also enable booking deposits for selected services.
          </p>
        )}
      </div>

      <div className="mb-3">
        <div className="text-sm font-semibold text-slate-950" aria-live="polite">
          {activeScreen.title}
        </div>
      </div>

      <div className={isHome ? "space-y-3" : "grid grid-cols-[72px_minmax(0,1fr)] items-start gap-3"}>
        <div className={isHome ? "flex flex-wrap gap-1" : "sticky top-24"} aria-label="Preview screens">
          {EXAMPLE_SCREENS.map((screen) => (
            <button
              key={screen.key}
              type="button"
              aria-pressed={activePreview === screen.key}
              onClick={() => setActivePreview(screen.key)}
              className={`text-left text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${
                isHome ? "rounded-full px-3 py-1.5" : "block w-full px-3 py-2"
              } ${
                activePreview === screen.key
                  ? isHome ? "bg-indigo-100 text-indigo-700" : "text-slate-950"
                  : "text-slate-400 hover:text-slate-950"
              }`}
            >
              {screen.label}
            </button>
          ))}
        </div>

        <div className="w-[420px] max-w-full rounded-[10px] border border-slate-200 bg-white p-2">
          <div className={`w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100 ${isHome ? "aspect-[1096/1650]" : "aspect-[1096/2425]"}`}>
            <Image
              src={activeScreen.src}
              alt={activeScreen.title}
              width={1096}
              height={2425}
              sizes={isHome ? "(max-width: 480px) 85vw, 380px" : "(max-width: 1100px) 28vw, 420px"}
              loading={isHome && activePreview === "store-home" ? "eager" : "lazy"}
              className={`h-full w-full object-top ${isHome ? "object-cover" : "object-contain"}`}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
