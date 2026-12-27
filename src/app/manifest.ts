import type { MetadataRoute } from "next";

/** For "Add to Home Screen" on Android and desktop installs: the new icon, full-bleed and maskable. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Squared",
    short_name: "Squared",
    description: "Split expenses with friends, then settle up in the apps you already use.",
    start_url: "/",
    display: "standalone",
    background_color: "#143b30",
    theme_color: "#143b30",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
