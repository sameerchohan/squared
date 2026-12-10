"use client";

import { useLinkStatus } from "next/link";
import { ArrowRightIcon, SpinnerIcon } from "./icons";

/**
 * The arrow inside a link between the dashboard and a group, which turns into
 * a spinner while that navigation is in flight.
 *
 * Both pages are rendered on the server with their data, and neither has a
 * route-level loading skeleton: a skeleton streamed ahead of the content
 * made every direct visit slower, because React holds back the real content
 * for a moment after a fallback has been shown. Without one, an in-app click
 * waits for the next page before anything changes, so this is the feedback
 * that the tap registered. Must be rendered inside a <Link>.
 */
export function NavArrow({
  className,
  back = false,
}: {
  className: string;
  back?: boolean;
}) {
  const { pending } = useLinkStatus();
  if (pending) {
    return <SpinnerIcon className={className.replace(/\s*rotate-180/, "")} />;
  }
  return <ArrowRightIcon className={back ? `${className} rotate-180` : className} />;
}
