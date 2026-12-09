import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { Frame } from "@/components/eggs/frame";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Spencer's Enterprises — Deliver your Home Needs" },
      {
        name: "description",
        content: "Order fresh eggs, water cans and everyday home essentials from Spencer's Enterprises.",
      },
      { property: "og:title", content: "Spencer's Enterprises — Deliver your Home Needs" },
      {
        property: "og:description",
        content: "Order fresh eggs, water cans and everyday home essentials from Spencer's Enterprises.",
      },
      { property: "og:image", content: "/og.jpg" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "theme-color", content: "#082b49" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Noto+Sans:wght@400;500;600;700&family=Noto+Sans+Tamil:wght@400;500;600;700&display=swap",
      },
      { rel: "apple-touch-icon", href: "/spencers-mark.jpg" },
    ],
  }),
  component: () => (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <Frame>
          <Outlet />
        </Frame>
        <Scripts />
      </body>
    </html>
  ),
});
