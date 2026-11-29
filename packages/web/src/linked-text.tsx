// Written text (a task's description) with its http(s) URLs as links that open in a new tab. Text stays text.
import { Link } from "@astryxdesign/core/Link";
import { linkLabel } from "./review-model.ts";
import { safeUrl, splitLinks } from "./view.ts";

/** `isShort`: show each link by its service's name instead of the URL. */
export function LinkedText({ text, isShort = false }: { text: string; isShort?: boolean }) {
  return (
    <>
      {splitLinks(text).map((p, i) =>
        p.url ? (
          <Link key={i} href={safeUrl(p.url)} target="_blank" rel="noopener" {...({ "data-testid": "text-link" } as object)}>
            {isShort ? linkLabel(p.url) : p.text}
          </Link>
        ) : (
          p.text
        ),
      )}
    </>
  );
}
