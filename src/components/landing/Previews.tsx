import Image from "next/image";

function Phone({ view, alt }: { view: "today" | "calendar"; alt: string }) {
  const file = `/screenshots/landing/mobile-${view}`;
  return (
    <figure className="min-w-0">
      <div className="phone-frame">
        <Image src={`${file}-light.png`} alt={alt} width={390} height={844} unoptimized className="block h-auto w-full dark:hidden" />
        <Image src={`${file}-dark.png`} alt={alt} width={390} height={844} unoptimized className="hidden h-auto w-full dark:block" />
      </div>
      <figcaption className="mt-3 text-center text-small font-medium text-ink-2">{view === "today" ? "Today" : "Calendar"}</figcaption>
    </figure>
  );
}

export function Phones() {
  return (
    <div className="phone-stage">
      <Phone view="today" alt="Today agenda with a review strip and deadlines" />
      <Phone view="calendar" alt="Monthly calendar with the selected day's deadlines" />
    </div>
  );
}
