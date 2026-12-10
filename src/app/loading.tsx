import { Skeleton } from "@/components/ui";

/**
 * Shown instantly when navigating to the dashboard from inside the app, while
 * the server renders it with its data. A direct visit never sees it.
 */
export default function Loading() {
  return (
    <div>
      <div className="h-16 w-full bg-[var(--masthead)]" />
      <div className="bg-[var(--masthead)] pb-9 pt-7">
        <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
          <Skeleton className="h-4 w-28 bg-white/10" />
          <Skeleton className="mt-3 h-10 w-52 bg-white/10" />
        </div>
      </div>
      <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8">
        <Skeleton className="h-72 w-full" />
      </div>
    </div>
  );
}
