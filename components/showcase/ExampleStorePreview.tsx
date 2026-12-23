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

export const EXAMPLE_STORE_DESCRIPTION = "Explore a sample customer hub with services, chat, updates, and booking management. Merchants can also enable booking deposits for selected services.";

export default function ExampleStorePreview({ showDescription = true }: { showDescription?: boolean }) {
  const [activePreview, setActivePreview] = useState<(typeof EXAMPLE_SCREENS)[number]["key"]>("store-home");
  const activeScreen = EXAMPLE_SCREENS.find((screen) => screen.key === activePreview) ?? EXAMPLE_SCREENS[0];

  return (
    <section aria-label="Example store preview" className="w-full min-w-0">
      <div className="mb-6">
        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">
          Example store
        </div>
        <h2 className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-slate-950">
          Luna Beauty Studio
        </h2>
        {showDescription && (
          <p className="mt-3 max-w-[420px] text-sm leading-6 text-slate-500">
            {EXAMPLE_STORE_DESCRIPTION}
          </p>
        )}
      </div>

      <div className="mb-3">
        <div className="text-sm font-semibold text-slate-950" aria-live="polite">
          {activeScreen.title}
        </div>
      </div>

      <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-3">
        <div className="sticky top-24" aria-label="Preview screens">
          {EXAMPLE_SCREENS.map((screen) => (
            <button
              key={screen.key}
              type="button"
              aria-pressed={activePreview === screen.key}
              onClick={() => setActivePreview(screen.key)}
              className={`block w-full px-3 py-2 text-left text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${
                activePreview === screen.key
                  ? "text-slate-950"
                  : "text-slate-400 hover:text-slate-950"
              }`}
            >
              {screen.label}
            </button>
          ))}
        </div>

        <div className="w-[420px] max-w-full rounded-[10px] border border-slate-200 bg-white p-2">
          <div className="aspect-[1096/2425] w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
            <Image
              src={activeScreen.src}
              alt={activeScreen.title}
              width={1096}
              height={2425}
              sizes="(max-width: 600px) calc(100vw - 150px), 420px"
              className="h-full w-full object-contain object-top"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
