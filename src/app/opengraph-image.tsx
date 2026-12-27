import { ogCard, OG_SIZE } from "@/components/og-card";

export const alt = "Squared: split expenses with friends and settle up for real";
export const size = OG_SIZE;
export const contentType = "image/png";

/** The card under any Squared link that isn't an invite. */
export default async function Image() {
  return ogCard({
    title: "Split expenses.\nSettle up for real.",
    subtitle: "Track shared costs with friends, then pay each other back in the apps you already use.",
  });
}
